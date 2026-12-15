jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('../../src/api/http', () => ({fetchWithTimeout: jest.fn()}));

import {EthereumAPI, resolveEthHistory} from '../../src/api/providers/ethereum';
import {CoinType} from '../../src/coins/types';
import {fetchWithTimeout} from '../../src/api/http';

const fetchMock = fetchWithTimeout as jest.Mock;
const PRIMARY = 'https://ethereum-rpc.publicnode.com';
const BACKUP = 'https://eth.drpc.org';
const ADDR = '0x1111111111111111111111111111111111111111';
const ok = (json: any) => Promise.resolve({ok: true, json: () => Promise.resolve(json)});
const down = () => Promise.reject(new Error('Request timed out'));

beforeEach(() => fetchMock.mockReset());
afterAll(() => jest.restoreAllMocks());
beforeAll(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));

describe('ETH RPC backup node', () => {
  test('main node down: the backup node answers', async () => {
    fetchMock.mockImplementation((url: string) =>
      url === PRIMARY ? down() : ok({jsonrpc: '2.0', id: 1, result: '0x10'}),
    );
    await expect(new EthereumAPI(CoinType.ETH).getBalance(ADDR)).resolves.toBe('16');
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual([PRIMARY, BACKUP]);
  });

  test('a node-side rejection is not retried on the backup', async () => {
    fetchMock.mockImplementation(() =>
      ok({jsonrpc: '2.0', id: 1, error: {code: -32000, message: 'insufficient funds'}}),
    );
    const a: any = new EthereumAPI(CoinType.ETH);
    await expect(a.rpcCall('eth_sendRawTransaction', ['0x00'])).rejects.toThrow('insufficient funds');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('both nodes down and no Etherscan key: the error names both', async () => {
    fetchMock.mockImplementation(down);
    await expect(new EthereumAPI(CoinType.ETH).getBalance(ADDR)).rejects.toThrow(/unavailable.*backup/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('both nodes down with a key: Etherscan answers', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith('https://api.etherscan.io/') ? ok({status: '1', message: 'OK', result: '32'}) : down(),
    );
    await expect(new EthereumAPI(CoinType.ETH, {apiKey: 'K'}).getBalance(ADDR)).resolves.toBe('32');
  });
});

describe('ETH history explorer', () => {
  const TX = {hash: '0xab', from: ADDR, to: '0x22', value: '5', gasUsed: '2', gasPrice: '3', timeStamp: '100', confirmations: '7'};

  test('no key: Routescan, no apikey sent', async () => {
    fetchMock.mockImplementation(() => ok({status: '1', message: 'OK', result: [TX]}));
    const txs = await new EthereumAPI(CoinType.USDT).getTransactionHistory(ADDR);
    const url: string = fetchMock.mock.calls[0][0];
    expect(url.startsWith('https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api?')).toBe(true);
    expect(url).toContain('action=tokentx');
    expect(url).not.toContain('apikey');
    expect(txs[0]).toMatchObject({txid: '0xab', amount: '5', fee: '6', direction: 'out'});
  });

  test('with a key: Etherscan', async () => {
    fetchMock.mockImplementation(() => ok({status: '1', message: 'OK', result: []}));
    await new EthereumAPI(CoinType.ETH, {apiKey: 'K'}).getTransactionHistory(ADDR);
    const url: string = fetchMock.mock.calls[0][0];
    expect(url.startsWith('https://api.etherscan.io/v2/api?')).toBe(true);
    expect(url).toContain('action=txlist');
    expect(url).toContain('apikey=K');
  });

  test('a Routescan error is shown, not taken for an empty history', async () => {
    fetchMock.mockImplementation(() => ok({status: '0', message: 'NOTOK', result: 'Max rate limit reached'}));
    await expect(new EthereumAPI(CoinType.ETH).getTransactionHistory(ADDR)).rejects.toThrow('Routescan: Max rate limit reached');
  });
});

describe('ETH history picker', () => {
  test('a saved choice wins; with none, a saved key means Etherscan', () => {
    expect(resolveEthHistory('routescan', 'K')).toBe('routescan');
    expect(resolveEthHistory('etherscan', undefined)).toBe('etherscan');
    expect(resolveEthHistory(undefined, 'K')).toBe('etherscan');
    expect(resolveEthHistory(undefined, '  ')).toBe('routescan');
  });

  test('Routescan picked: a saved key is not used for history or as a fallback', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith('https://api.routescan.io/') ? ok({status: '1', message: 'OK', result: []}) : down(),
    );
    const a = new EthereumAPI(CoinType.ETH, {apiKey: 'K', history: 'routescan'});
    await a.getTransactionHistory(ADDR);
    expect(fetchMock.mock.calls[0][0]).not.toContain('apikey');
    await expect(a.getBalance(ADDR)).rejects.toThrow(/backup/);
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes('etherscan.io'))).toBe(false);
  });

  test('Etherscan picked without a key: history says a key is needed', async () => {
    await expect(
      new EthereumAPI(CoinType.ETH, {history: 'etherscan'}).getTransactionHistory(ADDR),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ETH node picker', () => {
  test('dRPC picked: PublicNode is its backup', async () => {
    fetchMock.mockImplementation((url: string) =>
      url === BACKUP ? down() : ok({jsonrpc: '2.0', id: 1, result: '0x1'}),
    );
    await expect(new EthereumAPI(CoinType.ETH, {baseUrl: BACKUP}).getBalance(ADDR)).resolves.toBe('1');
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual([BACKUP, PRIMARY]);
  });
});
