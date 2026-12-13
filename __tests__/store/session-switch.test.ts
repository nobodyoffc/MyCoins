/**
 * Switching accounts or keys: a slow balance fetch for the previous key must not
 * land on the new one, and a watch-only key asks the FCH API with a key of its
 * own account.
 */
const pending: Array<(v: any) => void> = [];
jest.mock('../../src/api/api-registry', () => ({
  fetchAllBalances: jest.fn(() => new Promise(resolve => pending.push(resolve))),
  getProvider: jest.fn(),
  getFCHCommonApi: jest.fn(() => ({clearClientKey: jest.fn(), init: jest.fn()})),
  getFCHLegacyApi: jest.fn(() => ({clearClientKey: jest.fn(), setClientKey: jest.fn()})),
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('../../src/i18n', () => ({getT: () => (k: string) => k}));

import {CoinType} from '../../src/coins/types';
import {useWalletStore} from '../../src/store/wallet-store';
import {pickFchApiKey} from '../../src/store/account-store';

const addrs = (fch: string) =>
  Object.fromEntries(Object.values(CoinType).map(c => [c, c === CoinType.FCH ? fch : ''])) as any;

const allBalances = (fch: string) =>
  Object.fromEntries(Object.values(CoinType).map(c => [c, c === CoinType.FCH ? fch : '0']));

test('a fetch for the previous key does not overwrite the new key', async () => {
  const w = useWalletStore.getState();
  w.initializeForKey(addrs('F_OLD'));
  const oldFetch = useWalletStore.getState().refreshBalances();
  // Locked and logged in to another account before the old response came back.
  useWalletStore.getState().clearWallet();
  useWalletStore.getState().initializeForKey(addrs('F_NEW'));
  const newFetch = useWalletStore.getState().refreshBalances();

  pending[1](allBalances('200'));
  await newFetch;
  pending[0](allBalances('100'));
  await oldFetch;

  const fch = useWalletStore.getState().balances[CoinType.FCH];
  expect(fch.address).toBe('F_NEW');
  expect(fch.balanceRaw).toBe('200');
});

test('clearWallet drops a fetch still in flight', async () => {
  useWalletStore.getState().initializeForKey(addrs('F_A'));
  const f = useWalletStore.getState().refreshBalances();
  useWalletStore.getState().clearWallet();
  pending[pending.length - 1](allBalances('999'));
  await f;
  const fch = useWalletStore.getState().balances[CoinType.FCH];
  expect(fch.status).toBe('unfetched');
  expect(fch.balanceRaw).toBe('0');
});

describe('pickFchApiKey', () => {
  const key = (id: string, priv: boolean): any => ({
    id,
    privateKey: priv ? new Uint8Array(32).fill(1) : undefined,
    isWatchOnly: !priv,
    addresses: {},
  });

  test('a key with a private key uses its own', () => {
    const a = key('A', true);
    expect(pickFchApiKey(a, [key('B', true), a])).toBe(a);
  });

  test('a watch-only key borrows one from the same account', () => {
    const w = key('W', false);
    const b = key('B', true);
    expect(pickFchApiKey(w, [w, b])).toBe(b);
  });

  test('an account of watch-only keys has no API key', () => {
    const w = key('W', false);
    expect(pickFchApiKey(w, [w, key('X', false)])).toBeNull();
  });
});
