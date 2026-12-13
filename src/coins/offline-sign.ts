/**
 * Offline signing with Safe for watch-only keys.
 *
 * MyCoins holds only the public key. It picks the coins, writes an unsigned
 * request in Safe's RawTxInfo format, and shows it as QR. Safe signs it offline
 * and shows the signed TX as QR. MyCoins reads it back, checks it spends exactly
 * the coins it asked for and pays exactly whom it asked to, then broadcasts.
 *
 * Safe's format (Safe repo, MULTICHAIN_SIGNING_PLAN.md):
 *   {"ver":"2","chain":"BCH","sender":…,"inputs":[{birthTxId,birthIndex,value,owner}],
 *    "outputs":[{owner,value}],"changeTo":…,"feeRate":<coin per KB>}
 * `outputs` are the recipients only; Safe works out the fee from feeRate and
 * adds the change output itself.
 */

import {addressToScript} from './address-script';
import {CoinType} from './types';
import {TxInput, selectUTXOs} from './utxo-common';
import {
  bytesToHex,
  hexToBytes,
} from '../crypto/encoding';
import {doubleSha256} from '../crypto/hash';

/** Coins Safe can sign today. BTC, DOGE and ETH/ERC-20 follow as Safe adds them. */
export const SAFE_SIGNABLE: CoinType[] = [CoinType.FCH, CoinType.BCH];

export function canSignWithSafe(coin: CoinType): boolean {
  return SAFE_SIGNABLE.includes(coin);
}

/** Outputs at or below this are dust: nodes won't relay them. Matches Safe's TxChain. */
export const DUST: Partial<Record<CoinType, number>> = {
  [CoinType.FCH]: 1000,
  [CoinType.BCH]: 546,
};

/** Fee rate Safe accepts for BCH, in sat/byte (Safe's TxChain.minFeeRate/maxFeeRate). */
export const SAFE_MAX_FEE_RATE = 50;

export interface SafeRequestCash {
  birthTxId: string;
  birthIndex: number;
  value: number;
  owner: string;
}

export interface SafeRequest {
  ver: '2';
  chain: string;
  sender: string;
  inputs: SafeRequestCash[];
  outputs: {owner: string; value: number}[];
  changeTo: string;
  /** Coin per KB, as Safe reads it. */
  feeRate: number;
}

// --- Addresses ---

/** The output script paying `address` on `coin`; throws for anything else. */
export function outputScript(coin: CoinType, address: string): Uint8Array {
  if (!canSignWithSafe(coin)) throw new Error(`Safe can't sign ${coin} yet`);
  return addressToScript(coin, address);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// --- Request ---

/** sat/byte → coin per KB, Safe's unit. */
export function satPerByteToCoinPerKb(satPerByte: number): number {
  return Number((satPerByte / 100000).toFixed(8));
}

export function buildSafeRequest(params: {
  coin: CoinType;
  fromAddress: string;
  toAddress: string;
  amountSats: number;
  satPerByte: number;
  utxos: TxInput[];
}): {request: SafeRequest; json: string; maxFee: number} {
  const {coin, fromAddress, toAddress, amountSats, satPerByte, utxos} = params;
  if (!canSignWithSafe(coin)) throw new Error(`Safe can't sign ${coin} yet`);
  outputScript(coin, toAddress); // throws on a bad address
  outputScript(coin, fromAddress);
  if (!Number.isInteger(amountSats) || amountSats <= (DUST[coin] ?? 546)) {
    throw new Error('Amount is too small (dust)');
  }
  if (!Number.isInteger(satPerByte) || satPerByte < 1 || satPerByte > SAFE_MAX_FEE_RATE) {
    throw new Error(`Fee rate must be 1–${SAFE_MAX_FEE_RATE} sat/byte`);
  }

  // MyCoins' estimate (148 B per input) is above Safe's (141 B for a Schnorr
  // input), so the coins picked here always cover the fee Safe will charge.
  const {selected, fee} = selectUTXOs(utxos, amountSats, satPerByte, 2);

  const request: SafeRequest = {
    ver: '2',
    chain: coin,
    sender: fromAddress,
    inputs: selected.map(u => ({
      birthTxId: u.txid,
      birthIndex: u.vout,
      value: u.value,
      owner: fromAddress,
    })),
    outputs: [{owner: toAddress.trim(), value: amountSats}],
    changeTo: fromAddress,
    feeRate: satPerByteToCoinPerKb(satPerByte),
  };
  // Change under dust goes to the fee, so the fee can reach the estimate plus dust.
  return {request, json: JSON.stringify(request), maxFee: fee + (DUST[coin] ?? 546)};
}

/**
 * The request as QR text: one code when it fits comfortably, else chunks Safe
 * joins in order (plain text, no headers, as Safe's own QrPages).
 */
/**
 * Splits text into QR codes of at most `chunk` characters, Safe's own size (its
 * QRCodeGenerator makes 400-character codes), which phone cameras read off a screen
 * reliably. A big TX becomes several codes, scanned in order.
 */
export function qrChunks(text: string, single = 400, chunk = 400): string[] {
  if (text.length <= single) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += chunk) out.push(text.slice(i, i + chunk));
  return out;
}

// --- Signed TX ---

export interface ParsedTx {
  version: number;
  inputs: {txid: string; vout: number; scriptSig: Uint8Array; sequence: number}[];
  outputs: {value: number; script: Uint8Array}[];
  locktime: number;
  txid: string;
}

/** Parses a legacy-serialized TX (FCH/BCH/BTC without witness); throws unless it is exactly one TX. */
export function parseTx(bytes: Uint8Array): ParsedTx {
  let p = 0;
  const need = (n: number) => {
    if (p + n > bytes.length) throw new Error('Transaction is incomplete');
  };
  const u8 = () => {
    need(1);
    return bytes[p++];
  };
  const u32 = () => {
    need(4);
    const v = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24);
    p += 4;
    return v >>> 0;
  };
  const u64 = () => {
    const lo = u32();
    const hi = u32();
    if (hi >= 0x200000) throw new Error('Value out of range');
    return hi * 0x100000000 + lo;
  };
  const varint = () => {
    const b = u8();
    if (b < 0xfd) return b;
    if (b === 0xfd) {
      need(2);
      const v = bytes[p] | (bytes[p + 1] << 8);
      p += 2;
      return v;
    }
    if (b === 0xfe) return u32();
    throw new Error('Count too large');
  };
  const take = (n: number) => {
    need(n);
    const s = bytes.slice(p, p + n);
    p += n;
    return s;
  };

  const version = u32();
  const nIn = varint();
  if (nIn === 0) throw new Error('No inputs (segwit or not a transaction)');
  const inputs = [];
  for (let i = 0; i < nIn; i++) {
    const txid = bytesToHex(take(32).reverse());
    const vout = u32();
    const scriptSig = take(varint());
    const sequence = u32();
    inputs.push({txid, vout, scriptSig, sequence});
  }
  const nOut = varint();
  const outputs = [];
  for (let i = 0; i < nOut; i++) {
    const value = u64();
    const script = take(varint());
    outputs.push({value, script});
  }
  const locktime = u32();
  if (p !== bytes.length) throw new Error('Extra bytes after the transaction');
  const txid = bytesToHex(doubleSha256(bytes).reverse());
  return {version, inputs, outputs, locktime, txid};
}

/** Joins scanned parts; `complete` once they form one whole transaction. */
export function joinSignedParts(parts: string[]): {hex: string; complete: boolean} {
  const hex = parts.map(s => s.trim()).join('');
  if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2 !== 0) return {hex, complete: false};
  try {
    parseTx(hexToBytes(hex));
    return {hex, complete: true};
  } catch {
    return {hex, complete: false};
  }
}

/**
 * Signed-TX codes read from images come in whatever order the images were picked.
 * Finds the order whose join is exactly one TX: the given order first, then every
 * other order (only for a few codes; Safe makes one code per 400 characters).
 */
export function orderSignedParts(parts: string[]): {hex: string; complete: boolean} {
  const clean = parts.map(p => p.replace(/\s+/g, '')).filter(p => p.length > 0);
  const asGiven = joinSignedParts(clean);
  if (asGiven.complete || clean.length < 2 || clean.length > 7) return asGiven;
  const used = new Array(clean.length).fill(false);
  const pick: string[] = [];
  let found: string | null = null;
  const walk = (): void => {
    if (found !== null) return;
    if (pick.length === clean.length) {
      const j = joinSignedParts(pick);
      if (j.complete) found = j.hex;
      return;
    }
    for (let i = 0; i < clean.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      pick.push(clean[i]);
      walk();
      pick.pop();
      used[i] = false;
    }
  };
  walk();
  return found !== null ? {hex: found, complete: true} : asGiven;
}

/**
 * Checks Safe's signed TX against the request before it is broadcast: the same
 * inputs in the same order, each signed; the requested payments first, exactly;
 * then at most one change output back to `changeTo`; fee within the estimate.
 */
export function checkSignedTx(
  hex: string,
  request: SafeRequest,
  coin: CoinType,
  maxFee: number,
): {txid: string; fee: number; change: number} {
  const tx = parseTx(hexToBytes(hex.trim()));

  if (tx.inputs.length !== request.inputs.length) throw new Error('Signed TX spends different coins');
  tx.inputs.forEach((inp, i) => {
    const want = request.inputs[i];
    if (inp.txid.toLowerCase() !== want.birthTxId.toLowerCase() || inp.vout !== want.birthIndex) {
      throw new Error('Signed TX spends different coins');
    }
    if (inp.scriptSig.length === 0) throw new Error('Signed TX has an unsigned input');
  });

  const n = request.outputs.length;
  if (tx.outputs.length < n || tx.outputs.length > n + 1) throw new Error('Signed TX has unexpected outputs');
  request.outputs.forEach((want, i) => {
    const got = tx.outputs[i];
    if (got.value !== want.value || !sameBytes(got.script, outputScript(coin, want.owner))) {
      throw new Error('Signed TX pays someone or something else');
    }
  });
  let change = 0;
  if (tx.outputs.length === n + 1) {
    const c = tx.outputs[n];
    if (!sameBytes(c.script, outputScript(coin, request.changeTo))) {
      throw new Error('Signed TX sends change elsewhere');
    }
    change = c.value;
  }

  const totalIn = request.inputs.reduce((s, c) => s + c.value, 0);
  const totalOut = tx.outputs.reduce((s, o) => s + o.value, 0);
  const fee = totalIn - totalOut;
  if (fee < 0 || fee > maxFee) throw new Error(`Unexpected fee: ${fee}`);
  return {txid: tx.txid, fee, change};
}
