/** Swap estimates, the pool queue, and pairing the payout with a swap order. */
jest.mock('../../src/api/api-registry', () => ({getProvider: jest.fn()}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import {CoinType, Transaction} from '../../src/coins/types';
import {findPayout, SwapOrder} from '../../src/store/swap-store';
import {estimateSwap} from '../../src/utils/swap-math';

const T0 = 1_800_000_000_000; // ms
const S0 = T0 / 1000;

function order(over: Partial<SwapOrder> = {}): SwapOrder {
  return {
    id: 'dep',
    keyId: 'k',
    createdAt: T0,
    serviceId: 's',
    serviceName: '',
    dealer: 'd',
    gTick: 'FCH',
    mTick: 'DOGE',
    sendCoin: CoinType.FCH,
    sendAddress: 'me',
    sendAmountRaw: '100000000',
    poolAddress: 'pool',
    confirmsNeeded: 3,
    depositSeen: true,
    depositConfirms: 0,
    receiveCoin: CoinType.DOGE,
    receiveAddress: 'me2',
    expectedRaw: '1000',
    receivePoolRaw: '50000',
    baselineTxids: ['old'],
    ...over,
  };
}

function tx(txid: string, amount: number, timestamp = S0 + 600, over: Partial<Transaction> = {}): Transaction {
  return {
    txid,
    coin: CoinType.DOGE,
    from: '',
    to: '',
    amount: String(amount),
    fee: '0',
    timestamp,
    confirmations: 1,
    direction: 'in',
    ...over,
  };
}

describe('estimateSwap', () => {
  test('small trade: tiny impact, output near spot', () => {
    const e = estimateSwap(1_000_000, 2_000_000, 1000, 0)!;
    expect(e.priceImpact).toBeCloseTo(0.000999, 5);
    expect(e.outRaw).toBe(1999);
  });
  test('trade as big as the pool: half the value lost', () => {
    const e = estimateSwap(1000, 1000, 1000, 0.01)!;
    expect(e.priceImpact).toBeCloseTo(0.5);
    expect(e.outRaw).toBe(495);
  });
  test('empty pool or input -> null', () => {
    expect(estimateSwap(0, 10, 1, 0)).toBeNull();
    expect(estimateSwap(10, 10, 0, 0)).toBeNull();
  });
});

describe('findPayout', () => {
  const none = new Set<string>();

  test('amount near the estimate matches at once', () => {
    const m = findPayout(order(), [tx('p', 900)], none, T0 + 60_000);
    expect(m).toEqual({tx: expect.objectContaining({txid: 'p'}), loose: false});
  });

  test('far-off amount waits until the deposit has its confirmations', () => {
    const h = [tx('p', 200)];
    expect(findPayout(order({depositConfirms: 2}), h, none, T0 + 60_000)).toBeUndefined();
    const m = findPayout(order({depositConfirms: 3}), h, none, T0 + 60_000);
    expect(m).toEqual({tx: expect.objectContaining({txid: 'p'}), loose: true});
  });

  test('without confirmation data, a loose match comes after 2 hours', () => {
    const h = [tx('p', 200)];
    expect(findPayout(order(), h, none, T0 + 60 * 60_000)).toBeUndefined();
    expect(findPayout(order(), h, none, T0 + 3 * 60 * 60_000)?.loose).toBe(true);
  });

  test('loose match skips txs before the deposit block, over the pool, rejected or claimed', () => {
    const o = order({depositConfirms: 5, depositTime: S0 + 3000, rejectedTxids: ['r']});
    const h = [
      tx('good', 300, S0 + 4000),
      tx('claimed', 300, S0 + 3900),
      tx('r', 300, S0 + 3800),
      tx('huge', 999_999, S0 + 3700),
      tx('early', 300, S0 + 100),
      tx('old', 1000, S0 - 99999),
    ];
    expect(findPayout(o, h, new Set(['claimed']), T0)?.tx.txid).toBe('good');
  });

  test('an in-band tx wins over an earlier out-of-band one', () => {
    const h = [tx('band', 1100, S0 + 900), tx('odd', 100, S0 + 700)];
    expect(findPayout(order({depositConfirms: 9}), h, none, T0)).toEqual({
      tx: expect.objectContaining({txid: 'band'}),
      loose: false,
    });
  });
});
