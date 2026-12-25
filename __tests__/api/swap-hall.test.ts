import {
  baseUnits,
  demoHallId,
  localGet,
  payoutFee,
  preview,
  refundFee,
  SwapHallReader,
  type Dealer,
} from '../../src/api/swap-hall';
import dealers from './fixtures/hall/dealers.json';
import history0 from './fixtures/hall/history0.json';
import history1 from './fixtures/hall/history1.json';
import history2 from './fixtures/hall/history2.json';
import payment from './fixtures/hall/payment.json';
import pending from './fixtures/hall/pending.json';

const sid = dealers.dealers[0].service.sid;
const page = (after: number) =>
  '/dealers/' + sid + '/history?after=' + after + '&limit=1';
const bch = 'e'.repeat(64);
const fch = 'd'.repeat(64);
const paymentPath = '/payments/BCH/' + bch;

function fixture() {
  const replies: Record<string, unknown> = {
    '/dealers': dealers,
    [page(0)]: history0,
    [page(1)]: history1,
    [page(2)]: history2,
    [paymentPath]: payment,
    ['/payments/FCH/' + fch]: pending,
  };
  const get = jest.fn(async (path: string) => {
    if (!(path in replies)) {
      throw new Error('offline');
    }
    return replies[path];
  });
  const client = new SwapHallReader(get, 1);
  const load = async () => {
    const directory = await client.directory(demoHallId);
    const dealer = directory.dealers[0];
    const history = await client.history(directory, dealer);
    return { directory, dealer, history };
  };
  return { client, replies, get, load };
}

test('binds separate audit results to this payment, point in history and exact refund', async () => {
  const { client, replies, load } = fixture();
  const { directory, dealer, history } = await load();
  const first = history[0];
  const path = '/audit/' + first.charges!.payReference;
  const read = () => client.audit(directory, dealer, first);
  await expect(read()).rejects.toThrow();
  const payerKey = '02' + 'b'.repeat(64);
  const report = {
    protocol: 'MySwap/audit/1',
    orderId: first.id,
    hallId: directory.hallId,
    dealerFid: dealer.dealerFid,
    owner: dealer.owner,
    tradingEnabled: false,
    status: 'UNVERIFIED',
    stage: 'SERVICE',
    bch: directory.tips.BCH,
    fch: directory.tips.FCH,
    deposit: {
      block: {
        ...first.block,
        network: 'BCH',
        time: first.included,
        id: first.txid,
        position: first.position,
      },
      amount: first.amount,
      depth: 2,
      payer: { publicKey: payerKey },
    },
  };
  replies[path] = report;
  expect(await read()).toMatchObject({
    status: 'UNVERIFIED',
    payerKey,
    links: [],
  });
  for (const change of [
    { orderId: 'other' },
    { status: 'PAYOUT_OBSERVED' },
    { bch: directory.tips.FCH },
    { deposit: { ...report.deposit, amount: first.amount + 1 } },
  ]) {
    replies[path] = { ...report, ...change };
    await expect(read()).rejects.toThrow();
  }
  const transfer = {
    action: 'refund',
    amount: first.amount - 260,
    network: 'BCH',
    depth: 2,
    txid: fch,
  };
  const full = {
    ...report,
    status: 'REFUND_OBSERVED',
    stage: 'COMPLETE_RANGE',
    terms: { ...dealer, fch: dealer.FCH, bch: dealer.BCH },
    settlement: { status: 'REFUND_OBSERVED', transfer },
  };
  replies[path] = full;
  expect((await read()).links[0].amount).toBe(first.amount - 260);
  transfer.amount++;
  await expect(read()).rejects.toThrow();
});

test('reads public pages only and independently computes the order ID, charges and references', async () => {
  const { client, get, load } = fixture();
  const { directory, dealer, history } = await load();
  expect(dealer.FCH.reserve).toBe(10100249999000);
  expect(history.map(c => c.status)).toEqual([
    'OBSERVED',
    'OBSERVED',
    'DONATION',
  ]);
  expect(history[2].charges).toBeUndefined();
  const [credit] = await client.payment(directory, dealer, 'BCH', bch, history);
  expect(credit.id).toBe([sid, 'BCH', bch, 1].join('|'));
  expect(credit.charges).toMatchObject({
    swap: 20000,
    hall: 5000,
    refund: 260,
    payReference: payment.credits[0].payReference,
  });
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/dealers',
    page(0),
    page(1),
    page(2),
    paymentPath,
  ]);
});

test('distinguishes pending credits from unknown payments and missing records', async () => {
  const { client, replies, load } = fixture();
  const { directory, dealer, history } = await load();
  const credits = await client.payment(directory, dealer, 'FCH', fch, history);
  expect(credits.map(c => c.status)).toEqual(['CONFIRMING', 'CONFIRMING']);
  const empty = { ...payment, credits: [] };
  replies['/payments/FCH/' + fch] = empty;
  expect(await client.payment(directory, dealer, 'FCH', fch, history)).toEqual(
    [],
  );
  replies[paymentPath] = empty;
  await expect(
    client.payment(directory, dealer, 'BCH', bch, history),
  ).rejects.toThrow();
});

test('rejects a missing page and a disconnected hall without replacing a previous read', async () => {
  const { replies, load } = fixture();
  const previous = await load();
  delete replies[page(1)];
  await expect(load()).rejects.toThrow('offline');
  delete replies['/dealers'];
  await expect(load()).rejects.toThrow('offline');
  expect(previous.history).toHaveLength(3);
});

test.each([
  { snapshotId: demoHallId },
  { dealerSid: demoHallId },
  { after: 0 },
  { ordersOnly: true },
  { hasMore: false },
  { nextAfter: 1 },
  { entries: [] },
  { total: 2 },
  { status: { ...dealers.status, coverage: 'FORK' } },
])('refuses inconsistent public history %p', async change => {
  const { replies, load } = fixture();
  replies[page(1)] = { ...history1, ...change };
  await expect(load()).rejects.toThrow();
});

test.each([
  { amount: Number.MAX_SAFE_INTEGER + 1 },
  { amount: -1 },
  { revision: demoHallId },
  { id: 'wrong' },
  { refundFee: 9 },
  { refundFee: 500 },
  { eligibleHeight: 999 },
  { kind: 'PAID' },
])('rejects invalid event evidence %p', async change => {
  const { replies, load } = fixture();
  const row = history1.entries[0];
  replies[page(1)] = {
    ...history1,
    entries: [{ ...row, event: { ...row.event, ...change } }],
  };
  await expect(load()).rejects.toThrow();
});

test('never upgrades a deposit to paid or trusts mismatched references', async () => {
  const { client, replies, load } = fixture();
  const { directory, dealer, history } = await load();
  for (const change of [{ status: 'PAID' }, { payReference: demoHallId }]) {
    replies[paymentPath] = {
      ...payment,
      credits: [{ ...payment.credits[0], ...change }],
    };
    await expect(
      client.payment(directory, dealer, 'BCH', bch, history),
    ).rejects.toThrow();
  }
});

test('requires pinned hall, disabled trading, and valid dealer plus vault reserves', async () => {
  const { client, replies, load } = fixture();
  await expect(client.directory(sid)).rejects.toThrow();
  replies['/dealers'] = {
    ...dealers,
    status: { ...dealers.status, tradingEnabled: true },
  };
  await expect(load()).rejects.toThrow();
  const d = dealers.dealers[0];
  replies['/dealers'] = {
    ...dealers,
    dealers: [{ ...d, fch: { ...d.fch, publicReserve: 0 } }],
  };
  await expect(load()).rejects.toThrow();
});

describe('localGet', () => {
  const url = 'http://127.0.0.1:8787/dealers';
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  function reply(overrides: {
    url?: string;
    length?: string | null;
    status?: number;
    body?: string;
  }) {
    const body = overrides.body ?? '{"ok":true}';
    const length =
      'length' in overrides ? overrides.length : String(body.length);
    globalThis.fetch = jest.fn(async () => ({
      status: overrides.status ?? 200,
      url: overrides.url ?? url,
      headers: {
        get: (name: string) => (name === 'content-length' ? length : null),
      },
      text: async () => body,
    })) as unknown as typeof fetch;
  }

  it('reads a bounded reply from the exact loopback URL', async () => {
    reply({});
    await expect(localGet('/dealers')).resolves.toEqual({ ok: true });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ method: 'GET', credentials: 'omit' }),
    );
  });

  it.each([
    ['a redirect elsewhere', { url: 'http://127.0.0.1:9999/dealers' }],
    ['an unreported final URL', { url: '' }],
    ['a missing Content-Length', { length: null }],
    ['an oversized Content-Length', { length: '1048577' }],
    ['a malformed Content-Length', { length: '1e3' }],
    ['a failed status', { status: 500 }],
  ])('rejects %s', async (_name, overrides) => {
    reply(overrides);
    await expect(localGet('/dealers')).rejects.toThrow();
  });
});

test('reads the published asset limits and derives the one-input fees', async () => {
  const { load } = fixture();
  const { dealer } = await load();
  for (const n of ['FCH', 'BCH'] as const) {
    expect(dealer[n]).toMatchObject({
      feeRate: 1,
      minOutput: 546,
      exposureBps: 2000,
    });
    expect(payoutFee(dealer[n])).toBe(294);
    expect(refundFee(dealer[n])).toBe(260);
  }
  expect(payoutFee({ feeRate: 3 })).toBe(882);
});

test.each([
  { feeRate: 0 },
  { minOutput: 0 },
  { exposureBps: 0 },
  { exposureBps: 10001 },
  { feeRate: -1 },
  { feeRate: 1.5 },
  { minOutput: undefined },
])('refuses published limits %p', async change => {
  const { replies, load } = fixture();
  const listing = dealers.dealers[0];
  replies['/dealers'] = {
    ...dealers,
    dealers: [
      {
        ...listing,
        service: {
          ...listing.service,
          fch: { ...listing.service.fch, ...change },
        },
      },
    ],
  };
  await expect(load()).rejects.toThrow();
});

describe('payment preview', () => {
  const U = 100_000_000;
  // The README's opening pool: 100,000 FCH and 10 BCH, 20 + 5 bps, the published trial limits.
  const side = (reserve: number) => ({
    reserve,
    confirmations: 2,
    feeRate: 1,
    minOutput: 546,
    exposureBps: 2000,
  });
  const dealer = {
    swapBps: 20,
    hallBps: 5,
    FCH: side(100_000 * U),
    BCH: side(10 * U),
  } as Dealer;

  test('matches the dealer engine to the unit', () => {
    // The README walkthrough: gross 0.09876482 BCH, delivered 0.09876188 BCH.
    expect(preview(dealer, 'FCH', 1000 * U)).toEqual({
      outcome: 'SWAP',
      gross: 9_876_482,
      net: 9_876_188,
      limit: 2 * U,
      nearLimit: false,
    });
  });

  test('keeps dust only when a payment can be neither swapped nor refunded', () => {
    // A refund costs 260 units at 1 unit per byte: 805 would leave 545, below 546. 805 FCH units
    // buy less than 546 BCH units, so they are dust.
    expect(preview(dealer, 'FCH', 805)).toEqual({ outcome: 'DUST' });
    expect(preview(dealer, 'FCH', 806)).toEqual({
      outcome: 'REFUND',
      reason: 'NET_TOO_SMALL',
      refund: 546,
    });
    // FBSP1V3: the swap is tried first, so 805 BCH units, which cannot be refunded, are swapped.
    expect(preview(dealer, 'BCH', 805)).toMatchObject({ outcome: 'SWAP' });
    // There is no minimum input: a small payment swaps if its payout reaches the minimum output.
    expect(preview(dealer, 'BCH', 806)).toMatchObject({ outcome: 'SWAP' });
    expect(preview(dealer, 'FCH', 5000)).toEqual({
      outcome: 'REFUND',
      reason: 'NET_TOO_SMALL',
      refund: 4740,
    });
  });

  test('refunds a payout below the minimum output', () => {
    // The rehearsal's reserves: 0.9 FCH buys 405 BCH units, 111 after the payout fee.
    const small = {...dealer, FCH: side(20_999_999_375), BCH: side(95_250)} as Dealer;
    expect(preview(small, 'FCH', 90_000_000)).toEqual({
      outcome: 'REFUND',
      reason: 'NET_TOO_SMALL',
      refund: 89_999_740,
    });
    expect(preview(small, 'FCH', 200_000_000)).toMatchObject({ outcome: 'SWAP' });
  });

  test('warns near the exposure limit and refunds above it', () => {
    const near = preview(dealer, 'FCH', 23_100 * U);
    expect(near).toMatchObject({ outcome: 'SWAP', nearLimit: true });
    expect(preview(dealer, 'FCH', 30_000 * U)).toEqual({
      outcome: 'REFUND',
      reason: 'ABOVE_LIMIT',
      refund: 30_000 * U - 260,
      limit: 2 * U,
    });
    expect(preview(dealer, 'BCH', 3 * U)).toMatchObject({
      reason: 'ABOVE_LIMIT',
      limit: 20_000 * U,
    });
    expect(() => preview(dealer, 'FCH', 0)).toThrow();
    expect(() => preview(dealer, 'FCH', 1.5)).toThrow();
  });
});

test('reads coin amounts exactly', () => {
  expect(baseUnits('1000')).toBe(100_000_000_000);
  expect(baseUnits('0.00001546')).toBe(1546);
  expect(baseUnits(' 0.5 ')).toBe(50_000_000);
  for (const bad of [
    '',
    '0',
    '1.123456789',
    '-1',
    '1e3',
    '1,5',
    '.5',
    '99999999999',
  ]) {
    expect(baseUnits(bad)).toBeUndefined();
  }
});
