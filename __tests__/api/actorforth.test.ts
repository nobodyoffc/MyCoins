jest.mock('../../src/api/http', () => ({fetchWithTimeout: jest.fn()}));

import {ActorForthAPI} from '../../src/api/providers/actorforth';
import {CoinType} from '../../src/coins/types';
import {fetchWithTimeout} from '../../src/api/http';

const fetchMock = fetchWithTimeout as jest.Mock;
const BASE = 'https://rest.bch.actorforth.org/v2';
const DEALER = 'bitcoincash:qzxhy8h4ljh8gtwct9q2xfh5c56jz7vp9sdk6ymw36';
const reply = (json: any, ok = true, status = 200) =>
  Promise.resolve({ok, status, statusText: '', json: () => Promise.resolve(json)});

beforeEach(() => fetchMock.mockReset());

// Replies captured from rest.bch.actorforth.org on 2026-12-25, trimmed.
describe('ActorForth BCH provider', () => {
  test('confirmed balance leaves out an unconfirmed deposit', async () => {
    fetchMock.mockReturnValue(reply({balanceSat: 99916, unconfirmedBalanceSat: 6000}));
    await expect(new ActorForthAPI(CoinType.BCH).getBalance(DEALER)).resolves.toBe('93916');
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/address/details/${DEALER}`);
  });

  test('confirmed balance keeps coins an unconfirmed spend is taking', async () => {
    // Same address on Blockbook at the same moment: balance 703148, unconfirmed -6226.
    fetchMock.mockReturnValue(reply({balanceSat: 696922, unconfirmedBalanceSat: -6226}));
    await expect(new ActorForthAPI(CoinType.BCH).getBalance(DEALER)).resolves.toBe('703148');
  });

  test('UTXOs carry satoshis and the address script', async () => {
    fetchMock.mockReturnValue(reply({
      utxos: [
        {height: 0, txid: 'a0f33c924266f3ca8a2e006dffd8ab6be8563f29ce89a4b5980b6303d1425956', vout: 0, satoshis: 6000, amount: 0.00006, confirmations: 0},
        {height: 983198, txid: 'a0e2e85cc82732f6c4c3125e82e18d898e674598dbfd973f550356be2a5ef474', vout: 1, satoshis: 88916, amount: 0.00088916, confirmations: 46},
      ],
      scriptPubKey: '76a9148d721ef5fcae742dd85940a326f4c5352179812c88ac',
    }));
    const u = await new ActorForthAPI(CoinType.BCH).getUTXOs(DEALER);
    expect(u.map(x => x.value)).toEqual([6000, 88916]);
    expect(u[1]).toMatchObject({vout: 1, scriptPubKey: '76a9148d721ef5fcae742dd85940a326f4c5352179812c88ac'});
  });

  test('history converts BCH decimals to satoshis, newest first', async () => {
    const payer = 'bitcoincash:qrytx0gxadfnksnhen0gcthgtlmz93ufdcxaywzh9w';
    const out = (value: number, addr?: string) => ({value, scriptPubKey: addr ? {addresses: [addr]} : {}});
    fetchMock.mockReturnValue(reply({
      txs: [
        [{txid: '68b85e0a', confirmations: 23, blocktime: 1798177936, fees: 2.26e-6,
          vin: [{valueSat: 0.002, cashAddress: payer}], vout: [out(5e-5, DEALER), out(0.00194774, payer)]}, 200],
        [{txid: 'a0f33c92', fees: 2.26e-6,
          vin: [{valueSat: 0.00198658, cashAddress: payer}], vout: [out(6e-5, DEALER), out(0.00192432, payer)]}, 200],
        [{txid: 'c376b261', confirmations: 111, blocktime: 1798124606, fees: 2.94e-6,
          vin: [{valueSat: 0.0009525, cashAddress: DEALER}], vout: [out(4.025e-5, payer), out(0.00090931, DEALER), out(0)]}, 200],
      ],
      pagesTotal: 0,
    }));
    const api = new ActorForthAPI(CoinType.BCH);
    const h = await api.getTransactionHistory(DEALER);
    expect(h.map(t => [t.txid, t.direction, t.amount, t.fee, t.confirmations])).toEqual([
      ['c376b261', 'out', '4319', '294', 111],
      ['a0f33c92', 'in', '6000', '226', 0],
      ['68b85e0a', 'in', '5000', '226', 23],
    ]);
    await expect(api.getTransactionHistory(DEALER, 1)).resolves.toEqual([]);
  });

  test('a node error is reported, not taken as a result', async () => {
    fetchMock.mockReturnValue(reply({error: 'TX decode failed'}, false, 400));
    await expect(new ActorForthAPI(CoinType.BCH).broadcastTransaction('00')).rejects.toThrow('TX decode failed');
  });

  test('broadcast returns the txid', async () => {
    const id = '12803d1edfd01178049bf237de1f591c240db6a11a21249f4347d48e173086cf';
    fetchMock.mockReturnValue(reply(id));
    await expect(new ActorForthAPI(CoinType.BCH).broadcastTransaction('0200')).resolves.toBe(id);
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/rawtransactions/sendRawTransaction/0200`);
  });

  test('fee estimate follows the node relay fee', async () => {
    fetchMock.mockReturnValue(reply({relayfee: 0.00001}));
    await expect(new ActorForthAPI(CoinType.BCH).estimateFee()).resolves.toEqual({low: 1, medium: 1, high: 2});
  });

  test('a base URL ending in /v2 is not doubled', async () => {
    fetchMock.mockReturnValue(reply({balanceSat: 0, unconfirmedBalanceSat: 0}));
    await new ActorForthAPI(CoinType.BCH, {baseUrl: 'https://rest.bch.actorforth.org/v2/'}).getBalance(DEALER);
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/address/details/${DEALER}`);
  });
});
