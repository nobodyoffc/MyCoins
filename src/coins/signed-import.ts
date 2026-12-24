/**
 * A transaction signed in Safe outside MyCoins, pasted only to be broadcast.
 *
 * Safe can sign a request pasted straight into it, such as a MySwap dealer payout. MyCoins never
 * saw the request, so it checks the signed TX on its own terms before offering to broadcast it:
 * it spends only listed unspent coins of this watch-only key, every input is signed, each output
 * pays a plain address or carries one zero-value OP_RETURN, and the fee is within what Safe signs.
 * The user then sees every output, the data and the fee, and confirms.
 */

import {CoinType} from './types';
import {DUST, parseTx, safeMaxFeeRate} from './offline-sign';
import {addressToScript} from './address-script';
import {bytesToHex, encodeCashAddr, hexToBytes, toBase58Check} from '../crypto/encoding';

export interface ListedCoin {
  txid: string;
  vout: number;
  value: number;
}

export interface ReviewedOutput {
  to: string;
  value: number;
  /** Paid back to this key: change. */
  self: boolean;
}

export interface ReviewedTx {
  txid: string;
  inputs: number;
  outputs: ReviewedOutput[];
  /** OP_RETURN text, or hex when it is not printable text. */
  data?: string;
  fee: number;
  /** Sent to others: every output that does not return to this key. */
  sent: number;
}

const FCH_VERSION = 0x23;

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function check(ok: boolean, message: string): void {
  if (!ok) throw new Error(message);
}

/** The address a P2PKH script pays, or null for any other script. */
function p2pkhAddress(coin: CoinType, s: Uint8Array): string | null {
  if (s.length !== 25 || s[0] !== 0x76 || s[1] !== 0xa9 || s[2] !== 0x14 || s[23] !== 0x88 || s[24] !== 0xac) {
    return null;
  }
  const hash = s.slice(3, 23);
  return coin === CoinType.FCH ? toBase58Check(hash, FCH_VERSION) : encodeCashAddr('bitcoincash', hash);
}

/** OP_RETURN with one push, as Safe writes it; returns the pushed bytes or null. */
function opReturnData(s: Uint8Array): Uint8Array | null {
  if (s.length < 2 || s[0] !== 0x6a) return null;
  if (s[1] >= 1 && s[1] <= 75 && s.length === 2 + s[1]) return s.slice(2);
  if (s[1] === 0x4c && s.length >= 3 && s.length === 3 + s[2]) return s.slice(3);
  return null;
}

function shown(data: Uint8Array): string {
  const printable = data.every(b => b >= 0x20 && b < 0x7f);
  return printable ? String.fromCharCode(...data) : bytesToHex(data);
}

export function reviewSignedTx(
  hex: string,
  ctx: {coin: CoinType; address: string; coins: ListedCoin[]},
): ReviewedTx {
  const {coin, address} = ctx;
  check(coin === CoinType.FCH || coin === CoinType.BCH, 'Only FCH and BCH transactions can be broadcast here');
  const clean = hex.replace(/\s+/g, '');
  check(/^([0-9a-fA-F]{2})+$/.test(clean), 'Not a transaction');
  const tx = parseTx(hexToBytes(clean));
  check(tx.version === 1 || tx.version === 2, 'Unsupported transaction version');
  check(tx.inputs.length > 0 && tx.outputs.length > 0, 'Transaction is empty');

  const listed = new Map(ctx.coins.map(c => [`${c.txid.toLowerCase()}:${c.vout}`, c.value]));
  const spent = new Set<string>();
  let totalIn = 0;
  for (const inp of tx.inputs) {
    const id = `${inp.txid.toLowerCase()}:${inp.vout}`;
    const value = listed.get(id);
    check(value !== undefined, 'It spends a coin that is not an unspent coin of this key');
    check(!spent.has(id), 'It spends the same coin twice');
    check(inp.scriptSig.length > 0 && inp.witness.length === 0, 'It has an unsigned input');
    spent.add(id);
    totalIn += value!;
  }

  const self = addressToScript(coin, address);
  const minimum = DUST[coin] ?? 546;
  const outputs: ReviewedOutput[] = [];
  let data: string | undefined;
  let totalOut = 0;
  for (const out of tx.outputs) {
    totalOut += out.value;
    const pushed = opReturnData(out.script);
    if (pushed) {
      check(data === undefined, 'It carries more than one data output');
      check(out.value === 0, 'Its data output carries coins');
      data = shown(pushed);
      continue;
    }
    const to = p2pkhAddress(coin, out.script);
    check(to !== null, 'It pays a script MyCoins cannot show');
    check(out.value >= minimum, `It has an output below ${minimum}`);
    outputs.push({to: to!, value: out.value, self: same(out.script, self)});
  }
  check(outputs.length > 0, 'It pays no one');

  const fee = totalIn - totalOut;
  check(fee >= 0, 'It spends more than its coins hold');
  const size = clean.length / 2;
  check(fee <= size * safeMaxFeeRate(coin), `Unexpected fee: ${fee}`);
  const sent = outputs.filter(o => !o.self).reduce((s, o) => s + o.value, 0);
  return {txid: tx.txid, inputs: tx.inputs.length, outputs, data, fee, sent};
}
