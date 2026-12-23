jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

import {amountFromRaw, maxUtxoSend, MAX_SEND_INPUTS} from '../../src/coins/send-service';
import {buildSafeRequest, parseTx} from '../../src/coins/offline-sign';
import {buildBtcTransaction} from '../../src/coins/btc/tx-builder';
import {buildBchTransaction} from '../../src/coins/bch/tx-builder';
import {buildFchTransaction} from '../../src/coins/fch/tx-builder';
import {addressToScript} from '../../src/coins/address-script';
import {CoinType} from '../../src/coins/types';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';
import {getPublicKey} from '../../src/crypto/keys';
import {btcAddressPair, pubKeyToBtcSegwitAddress} from '../../src/crypto/address';

const KEY = hexToBytes('11'.repeat(32));
const SEGWIT = pubKeyToBtcSegwitAddress(getPublicKey(KEY, true));
const CLASSIC = btcAddressPair(SEGWIT)!.legacy;
const TO_BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const script = (a: string) => bytesToHex(addressToScript(CoinType.BTC, a));
const txid = (i: number) => i.toString(16).padStart(64, '0');

// The key's bc1q… and 1… coins, one too small to pay for itself at 10 sat/vB.
const BTC_UTXOS = [
  {txid: txid(1), vout: 0, value: 50000, scriptPubKey: script(SEGWIT)},
  {txid: txid(2), vout: 1, value: 30000, scriptPubKey: script(CLASSIC)},
  {txid: txid(3), vout: 0, value: 600, scriptPubKey: script(SEGWIT)},
  {txid: txid(4), vout: 2, value: 20000, scriptPubKey: script(SEGWIT)},
];

describe('amountFromRaw', () => {
  test('writes raw units as a plain decimal', () => {
    expect(amountFromRaw(123450000, 8)).toBe('1.2345');
    expect(amountFromRaw(100000000, 8)).toBe('1');
    expect(amountFromRaw(546, 8)).toBe('0.00000546');
    expect(amountFromRaw(0n, 8)).toBe('0');
    expect(amountFromRaw('1000000000000000001', 18)).toBe('1.000000000000000001');
    expect(amountFromRaw(5, 0)).toBe('5');
  });
});

describe('maxUtxoSend', () => {
  test('BTC: every coin worth its fee, less the fee', () => {
    const max = maxUtxoSend(CoinType.BTC, BTC_UTXOS, 10, false);
    expect(max.utxos.map(u => u.value)).toEqual([50000, 30000, 20000]);
    // 68 + 148 + 68 inputs, 2 x 34 + 10 for the rest.
    expect(max.amountSats).toBe(100000 - (68 + 148 + 68 + 78) * 10);
    // The numbers the screen shows add up to the coins listed.
    expect(max.fee).toBe((68 + 148 + 68 + 78) * 10);
    expect(max.small).toEqual({count: 1, value: 600});
    expect(max.over).toEqual({count: 0, value: 0});
    expect(max.amountSats + max.fee + max.small.value + max.over.value).toBe(max.listedTotal);
    expect(max.listedTotal).toBe(100600);
  });

  test('BTC: the signed TX spends them all and has no change', () => {
    const max = maxUtxoSend(CoinType.BTC, BTC_UTXOS, 10, false);
    const signed = buildBtcTransaction({
      utxos: max.utxos,
      recipients: [{address: TO_BTC, value: max.amountSats}],
      changeAddress: SEGWIT,
      feeRate: 10,
      privateKey: KEY,
    });
    const tx = parseTx(hexToBytes(signed.rawHex));
    expect(tx.inputs.length).toBe(3);
    expect(tx.outputs.length).toBe(1);
    expect(tx.outputs[0].value).toBe(max.amountSats);
  });

  test('BTC with Safe: the request takes every coin and no change', () => {
    const max = maxUtxoSend(CoinType.BTC, BTC_UTXOS, 10, true);
    expect(max.amountSats).toBe(100000 - (68 + 148 + 68 + 112) * 10);
    const built = buildSafeRequest({
      coin: CoinType.BTC,
      fromAddress: SEGWIT,
      toAddress: TO_BTC,
      amountSats: max.amountSats,
      satPerByte: 10,
      utxos: max.utxos,
    });
    expect(built.request.inputs.length).toBe(3);
    expect(built.request.inputs.reduce((s, i) => s + i.value, 0) - max.amountSats).toBeLessThanOrEqual(
      built.maxFee,
    );
    expect(built.needPrevTxs).toEqual([txid(2)]);
  });

  test('BCH: the signed TX spends every coin and has no change', () => {
    const from = 'bitcoincash:qr78y59zz80dm3cwuk388r097pupwdguauvqmahfks';
    const to = 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';
    const utxos = [
      {txid: txid(5), vout: 0, value: 100000},
      {txid: txid(6), vout: 1, value: 50000},
    ];
    const max = maxUtxoSend(CoinType.BCH, utxos, 1, false);
    expect(max.amountSats).toBe(150000 - (2 * 148 + 78));
    const tx = parseTx(hexToBytes(
      buildBchTransaction({
        utxos: max.utxos,
        recipients: [{address: to, value: max.amountSats}],
        changeAddress: from,
        feeRate: 1,
        privateKey: KEY,
      }).rawHex,
    ));
    expect(tx.inputs.length).toBe(2);
    expect(tx.outputs.length).toBe(1);
  });

  test(`at most the ${MAX_SEND_INPUTS} largest coins`, () => {
    const many = Array.from({length: MAX_SEND_INPUTS + 5}, (_, i) => ({txid: txid(i + 10), vout: 0, value: 10000 + i}));
    const max = maxUtxoSend(CoinType.BCH, many, 1, false);
    expect(max.utxos.length).toBe(MAX_SEND_INPUTS);
    expect(Math.min(...max.utxos.map(u => u.value))).toBe(10005);
    expect(max.over).toEqual({count: 5, value: 10000 + 10001 + 10002 + 10003 + 10004});
    expect(max.amountSats + max.fee + max.over.value).toBe(max.listedTotal);
  });

  test('a coin listed twice counts once', () => {
    const coin = {txid: txid(8), vout: 0, value: 100000};
    const max = maxUtxoSend(CoinType.BCH, [coin, {...coin, txid: coin.txid.toUpperCase()}], 1, false);
    expect(max.utxos.length).toBe(1);
    expect(max.listedTotal).toBe(100000);
    expect(max.amountSats).toBe(100000 - (148 + 78));
  });

  test('exactly 546 is sent, and kept as change; 545 is dust', () => {
    const from = 'bitcoincash:qr78y59zz80dm3cwuk388r097pupwdguauvqmahfks';
    const to = 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';
    const coin = (value: number) => [{txid: txid(9), vout: 0, value}];
    expect(maxUtxoSend(CoinType.BCH, coin(226 + 546), 1, false).amountSats).toBe(546);
    expect(() => maxUtxoSend(CoinType.BCH, coin(226 + 545), 1, false)).toThrow();
    const outputs = (build: typeof buildBchTransaction, value: number, pay: string, change: string) =>
      parseTx(hexToBytes(build({
        utxos: coin(value), recipients: [{address: pay, value: 10000}], changeAddress: change, feeRate: 1, privateKey: KEY,
      }).rawHex)).outputs.map(o => o.value);
    // One input, two outputs: 148 + 2 x 34 + 10 on BCH and FCH.
    expect(outputs(buildBchTransaction, 10000 + 226 + 546, to, from)).toEqual([10000, 546]);
    expect(outputs(buildBchTransaction, 10000 + 226 + 545, to, from)).toEqual([10000]);
    const fch = 'FEk41Kqjar45fLDriztUDTUkdki7mmcjWK';
    expect(outputs(buildFchTransaction, 10000 + 226 + 546, fch, fch)).toEqual([10000, 546]);
    expect(outputs(buildFchTransaction, 10000 + 226 + 545, fch, fch)).toEqual([10000]);
    // A bc1q… input is 68 vB.
    const btc = (value: number) => parseTx(hexToBytes(buildBtcTransaction({
      utxos: [{...coin(value)[0], scriptPubKey: script(SEGWIT)}],
      recipients: [{address: TO_BTC, value: 10000}], changeAddress: SEGWIT, feeRate: 1, privateKey: KEY,
    }).rawHex)).outputs.map(o => o.value);
    expect(btc(10000 + 146 + 546)).toEqual([10000, 546]);
    expect(btc(10000 + 146 + 545)).toEqual([10000]);
  });

  test('nothing worth sending throws', () => {
    expect(() => maxUtxoSend(CoinType.BTC, [], 10, false)).toThrow();
    expect(() => maxUtxoSend(CoinType.BTC, [BTC_UTXOS[2]], 10, false)).toThrow();
    expect(() => maxUtxoSend(CoinType.BCH, [{txid: txid(7), vout: 0, value: 700}], 1, false)).toThrow();
  });
});
