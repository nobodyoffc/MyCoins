jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import {EthereumAPI} from '../../src/api/providers/ethereum';
import {CoinType} from '../../src/coins/types';
import {keccak256} from '../../src/crypto/hash';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';

const RAW = '02ef01078459682f008509502f9000825208945aaeb6053f3e94c9b9a09f33669435e7ef1beaed872bb2c8eabcc00080c0';
const HASH = '0x' + bytesToHex(keccak256(hexToBytes(RAW)));

function api(send: () => Promise<any>, lookup: () => Promise<any>) {
  const a: any = new EthereumAPI(CoinType.ETH);
  a.rpcCall = jest.fn(send);
  a.rpcDirect = jest.fn(lookup);
  return a as EthereumAPI;
}

describe('ETH broadcast when the node does not answer', () => {
  test('a timeout, but the node has the TX: sent', async () => {
    const a = api(() => Promise.reject(new Error('ETH RPC unavailable: Request timed out')), () => Promise.resolve({hash: HASH}));
    await expect(a.broadcastTransaction(RAW)).resolves.toBe(HASH);
  });

  test('sent again: "already known", found by hash', async () => {
    const a = api(() => Promise.reject(new Error('ETH RPC error: already known')), () => Promise.resolve({hash: HASH}));
    await expect(a.broadcastTransaction(RAW)).resolves.toBe(HASH);
  });

  test('a timeout and the node has no such TX: the error stands', async () => {
    const a = api(() => Promise.reject(new Error('ETH RPC unavailable: Request timed out')), () => Promise.resolve(null));
    await expect(a.broadcastTransaction(RAW)).rejects.toThrow('timed out');
  });

  test('no answer to the lookup either: the error stands', async () => {
    const a = api(() => Promise.reject(new Error('ETH RPC unavailable: Request timed out')), () => Promise.reject(new Error('down')));
    await expect(a.broadcastTransaction(RAW)).rejects.toThrow('timed out');
  });
});
