import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

// Public observation client. No wallet state, accounts, signing, hints or dealer credentials.
export const demoHallId = 'a'.repeat(64);
export type Network = 'FCH' | 'BCH';
type Kind = 'PAYMENT' | 'INTERNAL' | 'DONATION' | 'REVIEW';
type Head = { height: number; hash: string };
type Tips = Record<Network, Head>;
type Side = {
  reserve: number;
  confirmations: number;
  /** Base units per byte. */
  feeRate: number;
  /** The smallest output the dealer sends; a smaller payout is refunded, a smaller refund is dust. */
  minOutput: number;
  exposureBps: number;
};
export type Dealer = {
  sid: string;
  dealerFid: string;
  owner: string;
  revision: string;
  swapBps: number;
  hallBps: number;
  FCH: Side;
  BCH: Side;
};
type Snapshot = {
  hallId: string;
  snapshotId: string;
  mode: 'CAPTURE' | 'HISTORICAL';
  checkedAt: number;
  tips: Tips;
};
export type Directory = Snapshot & { dealers: Dealer[] };
type Charges = {
  swap: number;
  hall: number;
  refund: number;
  payReference: string;
  holdReference: string;
  refundReference: string;
};
export type Credit = {
  id: string;
  network: Network;
  txid: string;
  output: number;
  kind: Kind;
  amount: number;
  block: Head;
  position: number;
  included: number;
  eligibleHeight: number;
  sequence: number;
  round: number;
  status: Exclude<Kind, 'PAYMENT'> | 'OBSERVED' | 'CONFIRMING';
  charges?: Charges;
};
type Get = (path: string) => Promise<unknown>;
type ObjectValue = Record<string, unknown>;

function check(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error('Incomplete or inconsistent hall observation');
  }
}

function object(value: unknown): ObjectValue {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as ObjectValue;
}

function array(value: unknown): unknown[] {
  check(Array.isArray(value));
  return value;
}

function uint(value: unknown, min = 0): number {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min,
  );
  return value;
}

function hex(value: unknown): string {
  check(
    typeof value === 'string' &&
      value.length === 64 &&
      /^[0-9a-f]+$/.test(value),
  );
  return value;
}

function head(value: unknown): Head {
  const h = object(value);
  return { height: uint(h.height), hash: hex(h.hash) };
}

function tips(value: unknown): Tips {
  const t = object(value);
  return { FCH: head(t.fch), BCH: head(t.bch) };
}

function snapshot(
  json: ObjectValue,
  hallId: string,
  expected?: Snapshot,
): Snapshot {
  const status = object(json.status);
  check(
    json.protocol === 'SwapHall/observation/1' && json.hallId === hex(hallId),
  );
  check(json.mode === 'CAPTURE' || json.mode === 'HISTORICAL');
  check(status.coverage === 'COMPLETE' && status.tradingEnabled === false);
  const result = {
    hallId,
    mode: json.mode,
    snapshotId: hex(json.snapshotId),
    checkedAt: uint(status.checkedAt, 1),
    tips: tips(status.tips),
  } satisfies Snapshot;
  if (expected) {
    check(
      result.mode === expected.mode &&
        result.snapshotId === expected.snapshotId,
    );
    check(JSON.stringify(result.tips) === JSON.stringify(expected.tips));
  }
  return result;
}

function side(balance: unknown, service: unknown): Side {
  const b = object(balance);
  const terms = object(service);
  const reserve = uint(b.publicReserve);
  check(reserve === uint(b.dealer) + uint(b.vault));
  const exposureBps = uint(terms.exposureBps, 1);
  check(exposureBps <= 10000);
  const result = {
    reserve,
    confirmations: uint(terms.confirmations, 1),
    feeRate: uint(terms.feeRate, 1),
    minOutput: uint(terms.minOutput, 1),
    exposureBps,
  };
  check(Number.isSafeInteger(payoutFee(result)));
  return result;
}

/**
 * Transaction sizes in bytes on FCH and BCH: 10, plus 141 per compressed P2PKH Schnorr input,
 * 34 per P2PKH output and 75 for the settlement reference.
 */
const REFUND_SIZE = 10 + 141 + 34 + 75;
const PAYOUT_SIZE = 10 + 141 + 2 * 34 + 75;

/** A refund's charge: one input, the customer's output and the reference, at the fee rate. */
export const refundFee = (s: Pick<Side, 'feeRate'>) => s.feeRate * REFUND_SIZE;

/** A payout's charge: one input, the customer's output, change and the reference. */
export const payoutFee = (s: Pick<Side, 'feeRate'>) => s.feeRate * PAYOUT_SIZE;

/** Base units from a decimal coin amount with at most 8 places, or undefined. */
export function baseUnits(text: string): number | undefined {
  const m = /^(\d{1,10})(?:\.(\d{1,8}))?$/.exec(text.trim());
  if (!m) {
    return undefined;
  }
  const value =
    Number(m[1]) * 100_000_000 + Number((m[2] ?? '').padEnd(8, '0'));
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export type Preview =
  | { outcome: 'DUST' }
  | {
      outcome: 'REFUND';
      reason: 'NET_TOO_SMALL' | 'ABOVE_LIMIT';
      refund: number;
      limit?: number;
    }
  | {
      outcome: 'SWAP';
      gross: number;
      net: number;
      limit: number;
      nearLimit: boolean;
    };

const floorBps = (amount: bigint, bps: number) =>
  (amount * BigInt(bps)) / 10000n;

/**
 * What the dealer's published rules would do with a payment of `amount` base units on `input`,
 * priced against the listed reserves. The reserves the hall lists can be minutes old and every
 * earlier order moves the price, so every outcome is an estimate. The swap is tried first
 * (FBSP1V3); a payment that cannot be swapped is refunded, or kept as DUST when its refund
 * would be below the minimum output. A payment near the exposure limit may also wait for
 * capacity or be refunded.
 */
export function preview(
  dealer: Dealer,
  input: Network,
  amount: number,
): Preview {
  check(Number.isSafeInteger(amount) && amount > 0);
  const from = dealer[input];
  const to = dealer[input === 'FCH' ? 'BCH' : 'FCH'];
  const refund = amount - refundFee(from);
  const dust = refund < from.minOutput;
  const a = BigInt(amount);
  const effective =
    a - floorBps(a, dealer.swapBps) - floorBps(a, dealer.hallBps);
  const x = BigInt(from.reserve);
  const y = BigInt(to.reserve);
  const gross = x + effective === 0n ? 0n : (y * effective) / (x + effective);
  const net = gross - BigInt(payoutFee(to));
  const limit = Number(floorBps(y, to.exposureBps));
  // A payout below the minimum output cannot be sent: the dealer refunds it.
  if (net < BigInt(to.minOutput)) {
    return dust ? { outcome: 'DUST' } : { outcome: 'REFUND', reason: 'NET_TOO_SMALL', refund };
  }
  if (gross > BigInt(limit)) {
    return dust ? { outcome: 'DUST' } : { outcome: 'REFUND', reason: 'ABOVE_LIMIT', refund, limit };
  }
  return {
    outcome: 'SWAP',
    gross: Number(gross),
    net: Number(net),
    limit,
    // Within 10% of the limit, a slightly older reserve or another order can change the result.
    nearLimit: gross * 10n > BigInt(limit) * 9n,
  };
}

function parseDealer(value: unknown, hallId: string): Dealer {
  const listing = object(value);
  const s = object(listing.service);
  check(listing.available === false && s.swapHallId === hallId);
  check(
    typeof s.owner === 'string' &&
      s.owner.length <= 256 &&
      s.owner.trim().length > 0,
  );
  const swapBps = uint(s.swapBps);
  const hallBps = uint(s.hallBps);
  check(swapBps + hallBps < 10000);
  const dealerFid = object(s.fch).dealer;
  check(typeof dealerFid === 'string' && dealerFid.length > 0);
  return {
    sid: hex(s.sid),
    dealerFid,
    revision: hex(s.revision),
    owner: s.owner,
    swapBps,
    hallBps,
    FCH: side(listing.fch, s.fch),
    BCH: side(listing.bch, s.bch),
  };
}

export function marker(id: string, action: 'pay' | 'hold' | 'refund'): string {
  // This version's order IDs and reference domains are strictly ASCII.
  const bytes = Uint8Array.from(
    ('MySwap/1|' + id + '|' + action).split('').map(c => c.charCodeAt(0)),
  );
  return bytesToHex(sha256(bytes));
}

function parseCredit(
  row: ObjectValue,
  dealer: Dealer,
  snapshotTips: Tips,
): Credit {
  const event = object(row.event);
  const { network, kind } = event;
  check(network === 'FCH' || network === 'BCH');
  check(
    kind === 'PAYMENT' ||
      kind === 'REVIEW' ||
      kind === 'INTERNAL' ||
      kind === 'DONATION',
  );
  const { confirmations } = dealer[network];
  const refundCharge = refundFee(dealer[network]);
  const block = head(event.block);
  const tip = snapshotTips[network];
  check(
    block.height <= tip.height &&
      (block.height !== tip.height || block.hash === tip.hash),
  );
  const eligibleHeight = uint(event.eligibleHeight);
  check(eligibleHeight === block.height + confirmations - 1);
  check(
    event.sid === dealer.sid &&
      event.revision === dealer.revision &&
      event.refundFee === refundCharge,
  );
  const txid = hex(event.txid);
  const output = uint(event.output);
  const id = [dealer.sid, network, txid, output].join('|');
  check(event.id === id);
  const sequence = uint(row.sequence);
  const round = uint(row.round);
  const pending = eligibleHeight > tip.height;
  check((sequence === 0) === pending && (round === 0) === pending);
  const amount = uint(event.amount, 1);
  const position = uint(event.position);
  check(kind === 'REVIEW' || position > 0);
  const fee = (bps: number) => Number((BigInt(amount) * BigInt(bps)) / 10000n);
  return {
    id,
    network,
    kind,
    txid,
    output,
    amount,
    position,
    block,
    included: uint(event.included, 1),
    sequence,
    round,
    eligibleHeight,
    status: pending ? 'CONFIRMING' : kind === 'PAYMENT' ? 'OBSERVED' : kind,
    charges:
      kind === 'PAYMENT'
        ? {
            swap: fee(dealer.swapBps),
            hall: fee(dealer.hallBps),
            refund: refundCharge,
            payReference: marker(id, 'pay'),
            holdReference: marker(id, 'hold'),
            refundReference: marker(id, 'refund'),
          }
        : undefined,
  };
}

export type Audit = {
  status: string;
  stage: string;
  payerKey?: string;
  revision?: string;
  links: { action: string; network: Network; txid: string; amount: number }[];
};

const MAX_BODY = 1048576;

// React Native follows redirects natively and reports the final URL, so any difference
// means the request left the expected endpoint. SwapHall always sends Content-Length, and
// the native clients stop reading at that length, so requiring it bounds the body.
export async function localGet(path: string): Promise<unknown> {
  check(__DEV__);
  const port = path.startsWith('/audit/') ? 8788 : 8787;
  const url = 'http://127.0.0.1:' + port + path;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'Cache-Control': 'no-store' },
    });
    check(response.status === 200 && response.url === url);
    const length = response.headers.get('content-length');
    check(
      length !== null &&
        /^[0-9]{1,7}$/.test(length) &&
        Number(length) <= MAX_BODY,
    );
    const text = await response.text();
    check(text.length <= MAX_BODY);
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

export class SwapHallReader {
  constructor(
    private readonly get: Get = localGet,
    private readonly limit = 50,
  ) {
    check(uint(limit, 1) <= 100);
  }

  async directory(hallId: string): Promise<Directory> {
    hex(hallId);
    const json = object(await this.get('/dealers'));
    const info = snapshot(json, hallId);
    const dealers = array(json.dealers).map(d => parseDealer(d, hallId));
    check(new Set(dealers.map(d => d.sid)).size === dealers.length);
    return { ...info, dealers };
  }

  // Cross-check the separately supplied audit report without changing a wallet order.
  async audit(
    directory: Directory,
    dealer: Dealer,
    credit: Credit,
  ): Promise<Audit> {
    check(
      directory.dealers.includes(dealer) &&
        credit.charges &&
        credit.id.startsWith(dealer.sid + '|'),
    );
    const a = object(await this.get('/audit/' + marker(credit.id, 'pay')));
    check(
      a.protocol === 'MySwap/audit/1' &&
        a.tradingEnabled === false &&
        a.orderId === credit.id &&
        a.hallId === directory.hallId &&
        a.dealerFid === dealer.dealerFid,
    );
    const { status, stage } = a;
    check(
      typeof status === 'string' &&
        typeof stage === 'string' &&
        ['PAYER', 'SERVICE', 'SETTLEMENT', 'COMPLETE_RANGE'].includes(stage),
    );
    const full = stage === 'COMPLETE_RANGE';
    check(
      full
        ? [
            'DEPOSIT_CONFIRMING',
            'PAYOUT_OBSERVED',
            'PAYOUT_CONFIRMING',
            'REFUND_OBSERVED',
            'REFUND_CONFIRMING',
            'IN_RECOVERY',
            'HOLD_CONFIRMING',
            'BELOW_REFUND_CUTOFF',
            'NO_SETTLEMENT_IN_RANGE',
          ].includes(status)
        : ['UNVERIFIED', 'DISPUTED'].includes(status),
    );
    const result: Audit = { status, stage, links: [] };
    if (stage === 'PAYER') return result;
    const deposit = object(a.deposit);
    const block = object(deposit.block);
    const tip = directory.tips[credit.network];
    const observed = head(a[credit.network.toLowerCase()]);
    check(
      tip.hash === observed.hash &&
        tip.height === observed.height &&
        block.network === credit.network &&
        block.id === credit.txid &&
        block.height === credit.block.height &&
        block.hash === credit.block.hash &&
        block.position === credit.position &&
        block.time === credit.included &&
        deposit.depth === tip.height - credit.block.height + 1 &&
        deposit.amount === credit.amount,
    );
    const key = object(deposit.payer).publicKey;
    check(typeof key === 'string' && /^0[23][0-9a-f]{64}$/.test(key));
    result.payerKey = key;
    if (stage === 'SERVICE') return result;
    const terms = object(a.terms);
    check(
      a.owner === dealer.owner &&
        terms.revision === dealer.revision &&
        terms.swapBps === dealer.swapBps &&
        terms.hallBps === dealer.hallBps,
    );
    for (const n of ['FCH', 'BCH'] as const) {
      const published = object(terms[n.toLowerCase()]);
      check(
        published.confirmations === dealer[n].confirmations &&
          published.feeRate === dealer[n].feeRate &&
          published.minOutput === dealer[n].minOutput,
      );
    }
    result.revision = dealer.revision;
    if (!full) return result;
    check(JSON.stringify(tips(a)) === JSON.stringify(directory.tips));
    const settlement = object(a.settlement);
    const payout = status.startsWith('PAYOUT_'),
      refund = status.startsWith('REFUND_');
    check(
      settlement.status === status &&
        'transfer' in settlement === (payout || refund),
    );
    if (!refund)
      check(
        'hold' in settlement ===
          (status === 'IN_RECOVERY' || status === 'HOLD_CONFIRMING'),
      );
    for (const name of ['hold', 'transfer']) {
      if (!(name in settlement)) continue;
      const link = object(settlement[name]);
      const action = name === 'hold' ? 'hold' : payout ? 'pay' : 'refund';
      const network =
        action === 'pay'
          ? credit.network === 'FCH'
            ? 'BCH'
            : 'FCH'
          : credit.network;
      const pending =
        action === 'hold'
          ? status === 'HOLD_CONFIRMING'
          : status.endsWith('_CONFIRMING');
      check(
        link.network === network &&
          link.action === action &&
          pending === uint(link.depth, 1) < dealer[network].confirmations,
      );
      const amount = uint(link.amount, 1);
      if (action === 'refund')
        check(amount === credit.amount - credit.charges.refund);
      if (action === 'hold') check(amount === credit.amount);
      result.links.push({ action, network, txid: hex(link.txid), amount });
    }
    return result;
  }

  async history(directory: Directory, dealer: Dealer): Promise<Credit[]> {
    check(directory.dealers.includes(dealer));
    const rows: Credit[] = [];
    const ids = new Set<string>();
    const rounds = new Map<number, { previous: Tips; current: Tips }>();
    let after = 0;
    let total: number | undefined;
    for (;;) {
      const path =
        '/dealers/' +
        hex(dealer.sid) +
        '/history?after=' +
        after +
        '&limit=' +
        this.limit;
      const page = object(await this.get(path));
      snapshot(page, directory.hallId, directory);
      check(
        page.dealerSid === dealer.sid &&
          page.after === after &&
          page.ordersOnly === false,
      );
      total = total ?? uint(page.total);
      check(total <= 500 && page.total === total);
      const entries = array(page.entries);
      check(entries.length === Math.min(this.limit, total - rows.length));
      for (const boundary of array(page.rounds)) {
        const r = object(boundary);
        const n = uint(r.number, 1);
        const next = { previous: tips(r.previous), current: tips(r.current) };
        check(
          !rounds.has(n) ||
            JSON.stringify(rounds.get(n)) === JSON.stringify(next),
        );
        rounds.set(n, next);
      }
      for (const value of entries) {
        const row = object(value);
        const credit = parseCredit(row, dealer, directory.tips);
        const round = rounds.get(credit.round);
        check(round && credit.round >= (rows[rows.length - 1]?.round ?? 0));
        const net = credit.network;
        const to = round.current[net];
        const tip = directory.tips[net];
        check(
          round.previous[net].height < credit.eligibleHeight &&
            credit.eligibleHeight <= to.height,
        );
        check(
          to.height <= tip.height &&
            (to.height !== tip.height || to.hash === tip.hash),
        );
        check(
          credit.block.height !== to.height || credit.block.hash === to.hash,
        );
        const eligibleTime = uint(row.eligibleTime, 1);
        check(
          dealer[net].confirmations !== 1 || eligibleTime === credit.included,
        );
        check(credit.sequence > after && !ids.has(credit.id));
        ids.add(credit.id);
        rows.push(credit);
        after = credit.sequence;
      }
      check(page.nextAfter === after && page.hasMore === rows.length < total);
      if (rows.length === total) {
        return rows;
      }
    }
  }

  // An empty result means unknown in this scan. Never infer failure, refund or delivery.
  async payment(
    directory: Directory,
    dealer: Dealer,
    network: Network,
    txid: string,
    history: Credit[],
  ): Promise<Credit[]> {
    check(
      directory.dealers.includes(dealer) &&
        (network === 'FCH' || network === 'BCH'),
    );
    const json = object(
      await this.get('/payments/' + network + '/' + hex(txid)),
    );
    snapshot(json, directory.hallId, directory);
    const matches: Credit[] = [];
    const ids = new Set<string>();
    for (const value of array(json.credits)) {
      const row = object(value);
      const event = object(row.event);
      check(event.network === network && event.txid === txid);
      if (hex(event.sid) !== dealer.sid) {
        continue;
      }
      const credit = parseCredit(row, dealer, directory.tips);
      check(credit.status === row.status && !ids.has(credit.id));
      ids.add(credit.id);
      for (const key of [
        'payReference',
        'holdReference',
        'refundReference',
      ] as const) {
        check(row[key] === credit.charges?.[key]);
      }
      matches.push(credit);
    }
    const known = history.filter(c => c.network === network && c.txid === txid);
    const eligible = matches.filter(c => c.sequence > 0);
    check(
      known.length === eligible.length &&
        known.every(c =>
          eligible.some(other => JSON.stringify(c) === JSON.stringify(other)),
        ),
    );
    return matches;
  }
}
