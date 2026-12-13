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

/**
 * Coins Safe can sign today. BTC only from the key's bc1q… (P2WPKH) address: classic
 * inputs need the previous TXs, which Safe doesn't take yet. DOGE and ETH/ERC-20 follow.
 */
export const SAFE_SIGNABLE: CoinType[] = [CoinType.FCH, CoinType.BCH, CoinType.BTC];

export function canSignWithSafe(coin: CoinType): boolean {
  return SAFE_SIGNABLE.includes(coin);
}

/** Outputs at or below this are dust: nodes won't relay them. Matches Safe's TxChain. */
export const DUST: Partial<Record<CoinType, number>> = {
  [CoinType.FCH]: 1000,
  [CoinType.BCH]: 546,
  [CoinType.BTC]: 546,
};

/** Highest fee rate Safe signs, in sat/byte (sat/vB on BTC): Safe's TxChain.maxFeeRate. */
export const SAFE_MAX_FEE_RATE: Partial<Record<CoinType, number>> = {
  [CoinType.FCH]: 50,
  [CoinType.BCH]: 50,
  [CoinType.BTC]: 200,
};

export function safeMaxFeeRate(coin: CoinType): number {
  return SAFE_MAX_FEE_RATE[coin] ?? 50;
}

/** A BTC P2WPKH output script: OP_0 <20-byte key hash>. */
function isP2wpkh(script: Uint8Array): boolean {
  return script.length === 22 && script[0] === 0x00 && script[1] === 0x14;
}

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
  const fromScript = outputScript(coin, fromAddress);
  if (coin === CoinType.BTC && !isP2wpkh(fromScript)) {
    throw new Error('Safe signs BTC from the bc1q… address only');
  }
  if (!Number.isInteger(amountSats) || amountSats <= (DUST[coin] ?? 546)) {
    throw new Error('Amount is too small (dust)');
  }
  const maxRate = safeMaxFeeRate(coin);
  if (!Number.isInteger(satPerByte) || satPerByte < 1 || satPerByte > maxRate) {
    throw new Error(`Fee rate must be 1–${maxRate} sat/${coin === CoinType.BTC ? 'vB' : 'byte'}`);
  }

  let spendable = utxos;
  let selection: {selected: TxInput[]; fee: number};
  if (coin === CoinType.BTC) {
    // Only the bc1q… coins: Safe signs every input as P2WPKH of the sender.
    spendable = utxos.filter(u => !u.scriptPubKey || sameBytes(hexToBytes(u.scriptPubKey), fromScript));
    // Safe: 11 vB + 68 per input + outputs (31–43 vB) + 31 change. Estimating 68 per
    // input and 3 x 34 + 10 for the rest stays above that for any recipient type.
    selection = selectUTXOs(spendable, amountSats, satPerByte, 3, () => 68);
  } else {
    // MyCoins' estimate (148 B per input) is above Safe's (141 B for a Schnorr
    // input), so the coins picked here always cover the fee Safe will charge.
    selection = selectUTXOs(spendable, amountSats, satPerByte, 2);
  }
  const {selected, fee} = selection;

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
  inputs: {txid: string; vout: number; scriptSig: Uint8Array; sequence: number; witness: Uint8Array[]}[];
  outputs: {value: number; script: Uint8Array}[];
  locktime: number;
  /** Hash of the serialization without witnesses (BIP141). */
  txid: string;
}

/**
 * Parses one TX, legacy (FCH, BCH, BTC) or with BTC SegWit witnesses (BIP144:
 * marker 00, flag 01, witnesses after the outputs); throws unless it is exactly one TX.
 */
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
  const segwit = bytes.length > 6 && bytes[4] === 0x00 && bytes[5] === 0x01;
  if (segwit) p += 2;
  const bodyStart = p;
  const nIn = varint();
  if (nIn === 0) throw new Error('No inputs: not a transaction');
  const inputs: ParsedTx['inputs'] = [];
  for (let i = 0; i < nIn; i++) {
    const txid = bytesToHex(take(32).reverse());
    const vout = u32();
    const scriptSig = take(varint());
    const sequence = u32();
    inputs.push({txid, vout, scriptSig, sequence, witness: []});
  }
  const nOut = varint();
  const outputs = [];
  for (let i = 0; i < nOut; i++) {
    const value = u64();
    const script = take(varint());
    outputs.push({value, script});
  }
  const bodyEnd = p;
  if (segwit) {
    for (const inp of inputs) {
      const n = varint();
      for (let j = 0; j < n; j++) inp.witness.push(take(varint()));
    }
    if (inputs.every(i => i.witness.length === 0)) throw new Error('SegWit marker without witnesses');
  }
  const locktime = u32();
  if (p !== bytes.length) throw new Error('Extra bytes after the transaction');
  const stripped = segwit
    ? new Uint8Array([...bytes.slice(0, 4), ...bytes.slice(bodyStart, bodyEnd), ...bytes.slice(p - 4, p)])
    : bytes;
  const txid = bytesToHex(doubleSha256(stripped).reverse());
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
    const signed = coin === CoinType.BTC
      ? inp.witness.length === 2 && inp.scriptSig.length === 0 // P2WPKH: [signature, pubkey]
      : inp.scriptSig.length > 0;
    if (!signed) throw new Error('Signed TX has an unsigned input');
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
