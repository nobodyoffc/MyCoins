/** A pending send to the key's own address takes only the fee from the balance. */
jest.mock('../../src/api/api-registry', () => ({fetchAllBalances: jest.fn(), getProvider: jest.fn()}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('../../src/i18n', () => ({getT: () => (k: string) => k}));

import {CoinType} from '../../src/coins/types';
import {isOwnAddress, pendingOutflow, useWalletStore} from '../../src/store/wallet-store';
import {getPublicKey} from '../../src/crypto/keys';
import {btcAddressPair, pubKeyToBtcSegwitAddress} from '../../src/crypto/address';
import {hexToBytes} from '../../src/crypto/encoding';

const SEGWIT = pubKeyToBtcSegwitAddress(getPublicKey(hexToBytes('11'.repeat(32)), true));
const CLASSIC = btcAddressPair(SEGWIT)!.legacy;
const OTHER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const BCH_FROM = 'bitcoincash:qr78y59zz80dm3cwuk388r097pupwdguauvqmahfks';

test('own addresses: either BTC address, any spelling', () => {
  expect(isOwnAddress(CoinType.BTC, SEGWIT, SEGWIT)).toBe(true);
  expect(isOwnAddress(CoinType.BTC, SEGWIT, SEGWIT.toUpperCase())).toBe(true);
  expect(isOwnAddress(CoinType.BTC, SEGWIT, CLASSIC)).toBe(true);
  expect(isOwnAddress(CoinType.BTC, CLASSIC, SEGWIT)).toBe(true);
  expect(isOwnAddress(CoinType.BTC, SEGWIT, OTHER)).toBe(false);
  expect(isOwnAddress(CoinType.BTC, SEGWIT, 'junk')).toBe(false);
  expect(isOwnAddress(CoinType.BCH, BCH_FROM, BCH_FROM.slice('bitcoincash:'.length))).toBe(true);
  expect(isOwnAddress(CoinType.ETH, '0xAbC', '0xabc')).toBe(true);
});

test('the user\'s max send to their own bc1q address leaves the balance less the fee', () => {
  const ptx = {
    txid: '9a695e49fd03bf8dc6d6f0653104e36d3f2f9811abbe9405a5c2430b02f27775',
    coin: CoinType.BTC,
    fromAddress: SEGWIT,
    toAddress: SEGWIT,
    amount: '17886',
    fee: '928',
    timestamp: Date.now(),
    balanceAtSend: '18814',
  };
  expect(pendingOutflow(ptx, SEGWIT)).toBe(928n);
  expect(pendingOutflow({...ptx, toAddress: OTHER}, SEGWIT)).toBe(17886n + 928n);

  const w = useWalletStore.getState();
  w.initializeForKey({[CoinType.BTC]: SEGWIT} as any);
  w.setBalance(CoinType.BTC, '0.00018814', '18814', SEGWIT);
  w.addPendingTx(ptx);
  expect(useWalletStore.getState().getDisplayBalance(CoinType.BTC)).toBe('17886');
});
