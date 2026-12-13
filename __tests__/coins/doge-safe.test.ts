/**
 * DOGE with Safe: the request carries every input's previous TX, and Safe's signed TX
 * (Safe repo, DogeTxTest.signsMyCoinsRequestJson) is byte-identical to MyCoins' own signer.
 */
import {attachPrevTxs, buildSafeRequest, checkSignedTx, parseTx} from '../../src/coins/offline-sign';
import {buildDogeTransaction} from '../../src/coins/doge/tx-builder';
import {addressToScript} from '../../src/coins/address-script';
import {CoinType} from '../../src/coins/types';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';
import {getPublicKey} from '../../src/crypto/keys';
import {pubKeyToAddress} from '../../src/crypto/address';

const KEY = hexToBytes('11'.repeat(32));
const FROM = pubKeyToAddress(getPublicKey(KEY, true), CoinType.DOGE);
const TO = pubKeyToAddress(getPublicKey(hexToBytes('22'.repeat(32)), true), CoinType.DOGE);

/** A one-input legacy TX (version 2) with these outputs. */
function prevTx(fill: string, outs: {value: number; to: string}[]): string {
  const u32 = (n: number) => bytesToHex(new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]));
  const u64 = (n: number) => u32(n % 0x100000000) + u32(Math.floor(n / 0x100000000));
  let hex = '02000000' + '01' + fill.repeat(32) + '00000000' + '00' + 'ffffffff';
  hex += outs.length.toString(16).padStart(2, '0');
  for (const o of outs) {
    const script = bytesToHex(addressToScript(CoinType.DOGE, o.to));
    hex += u64(o.value) + (script.length / 2).toString(16).padStart(2, '0') + script;
  }
  return hex + '00000000';
}

const PREV_A = prevTx('aa', [
  {value: 100_000_000, to: TO},
  {value: 3_000_000_000, to: FROM}, // 30 DOGE, our coin at index 1
]);
const PREV_B = prevTx('bb', [{value: 2_500_000_000, to: FROM}]); // 25 DOGE at index 0
const txidOf = (hex: string) => parseTx(hexToBytes(hex)).txid;
const UTXOS = [
  {txid: txidOf(PREV_A), vout: 1, value: 3_000_000_000},
  {txid: txidOf(PREV_B), vout: 0, value: 2_500_000_000},
];
const AMOUNT = 4_000_000_000; // 40 DOGE
const RATE = 1000; // koinu/byte = 0.01 DOGE/KB

function request() {
  const built = buildSafeRequest({
    coin: CoinType.DOGE,
    fromAddress: FROM,
    toAddress: TO,
    amountSats: AMOUNT,
    satPerByte: RATE,
    utxos: UTXOS,
  });
  return attachPrevTxs(built, {[txidOf(PREV_A)]: PREV_A, [txidOf(PREV_B)]: PREV_B});
}

test('every DOGE input asks for its previous TX', () => {
  const built = buildSafeRequest({
    coin: CoinType.DOGE, fromAddress: FROM, toAddress: TO, amountSats: AMOUNT, satPerByte: RATE, utxos: UTXOS,
  });
  expect(built.needPrevTxs.sort()).toEqual([txidOf(PREV_A), txidOf(PREV_B)].sort());
  expect(built.request.feeRate).toBe(0.01);
});

test('previous TXs are checked before they go to Safe', () => {
  const built = buildSafeRequest({
    coin: CoinType.DOGE, fromAddress: FROM, toAddress: TO, amountSats: AMOUNT, satPerByte: RATE, utxos: UTXOS,
  });
  expect(() => attachPrevTxs(built, {[txidOf(PREV_A)]: PREV_A})).toThrow(/missing/);
  // A previous TX under another coin's txid.
  expect(() => attachPrevTxs(built, {[txidOf(PREV_A)]: PREV_B, [txidOf(PREV_B)]: PREV_B})).toThrow(/match/);
});

test('fee floor and cap', () => {
  const at = (r: number) => () =>
    buildSafeRequest({coin: CoinType.DOGE, fromAddress: FROM, toAddress: TO, amountSats: AMOUNT, satPerByte: r, utxos: UTXOS});
  expect(at(999)).toThrow(/1000–10000 koinu\/byte/);
  expect(at(10001)).toThrow();
  expect(at(10000)).not.toThrow();
});

test("MyCoins' own DOGE signature passes the signed-TX check of the same request", () => {
  const {request: req, maxFee} = request();
  const signed = buildDogeTransaction({
    utxos: UTXOS,
    recipients: [{address: TO, value: AMOUNT}],
    changeAddress: FROM,
    feeRate: RATE,
    privateKey: KEY,
  });
  const checked = checkSignedTx(signed.rawHex, req, CoinType.DOGE, maxFee);
  // 2 inputs x 148 + 2 outputs x 34 + 10 = 374 bytes at 1000 koinu/byte.
  expect(checked.fee).toBe(374_000);
  expect(checked.change).toBe(5_500_000_000 - AMOUNT - 374_000);
  console.log(`DOGE_REQUEST=${JSON.stringify(req)}`);
  console.log(`DOGE_SIGNED=${signed.rawHex}`);
  console.log(`DOGE_TXID=${checked.txid} FROM=${FROM} TO=${TO}`);
});
