/**
 * Dealer payouts signed in Safe (FBSP1, MySwap rehearsal).
 *
 * The dealer engine decides a payout and writes it as a Safe request: its exact coins, the
 * customer's output, change back to the dealer and the settlement reference as OP_RETURN text.
 * MyCoins holds the dealer key watch-only. It checks the request, shows it to Safe as QR, checks
 * Safe's signed TX against it to the unit and only then broadcasts. It never builds or changes
 * a payout itself: a payout that is not exactly the engine's decision is refused.
 */

import {CoinType} from './types';
import {DUST, SafeRequest, checkSignedTx, outputScript, satPerByteToCoinPerKb} from './offline-sign';

/** The settlement reference: a SHA-256 digest as 64 lowercase hex characters. */
const REFERENCE = /^[0-9a-f]{64}$/;
const TXID = /^[0-9a-fA-F]{64}$/;
const MAX_INPUTS = 200;
/** Smallest refund or payout the protocol sends (FBSP1 dust cutoff), in base units. */
export const PAYOUT_MINIMUM = 546;
/** The settlement reference output: 8-byte value, length, OP_RETURN, push and 64 bytes of text. */
const REFERENCE_OUTPUT_SIZE = 75;
const FEE_RATE = 1; // unit per byte on FCH and BCH
const KEYS = new Set(['ver', 'chain', 'sender', 'inputs', 'outputs', 'changeTo', 'feeRate', 'opReturn']);
const CASH_KEYS = new Set(['birthTxId', 'birthIndex', 'value', 'owner']);

export interface DealerPayout {
  coin: CoinType.FCH | CoinType.BCH;
  request: SafeRequest;
  /** The request exactly as given: what Safe is shown. */
  json: string;
  pay: {to: string; value: number};
  reference: string;
  /** The fee Safe charges at 1 unit per byte, exactly. */
  fee: number;
  /** Change back to the dealer, or 0 when it would fall below Safe's smallest output. */
  change: number;
}

/** Serialized size of a payout: 10 + 141 per Schnorr P2PKH input + 34 per P2PKH output + 75. */
export function payoutSize(inputs: number, outputs: number): number {
  return 10 + 141 * inputs + 34 * outputs + REFERENCE_OUTPUT_SIZE;
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function onlyKeys(o: any, keys: Set<string>, what: string) {
  check(o && typeof o === 'object' && !Array.isArray(o), `Invalid ${what}`);
  for (const k of Object.keys(o)) check(keys.has(k), `Unexpected field in ${what}: ${k}`);
}

function units(n: unknown, min: number, what: string): number {
  check(typeof n === 'number' && Number.isSafeInteger(n) && n >= min, `Invalid ${what}`);
  return n as number;
}

/**
 * Reads a payout request from the dealer engine and works out exactly what Safe will sign.
 * `sender` is the address of the watch-only dealer key on that chain: the request must spend
 * only its coins and return change to it.
 */
export function parsePayout(text: string, sender: {coin: CoinType; address: string}): DealerPayout {
  let r: any;
  try {
    r = JSON.parse(text.trim());
  } catch {
    throw new Error('Not a payout request');
  }
  onlyKeys(r, KEYS, 'payout request');
  check(r.ver === '2', 'Unsupported request version');
  check(r.chain === 'FCH' || r.chain === 'BCH', 'Dealer payouts are on FCH or BCH');
  const coin = r.chain === 'FCH' ? CoinType.FCH : CoinType.BCH;
  check(coin === sender.coin, `This is a ${r.chain} payout: open it with the ${r.chain} dealer key`);
  check(r.sender === sender.address, 'The payout spends another key');
  check(r.changeTo === r.sender, 'Change must return to the dealer key');
  check(r.feeRate === satPerByteToCoinPerKb(FEE_RATE), 'The fee rate must be 1 unit per byte');
  check(typeof r.opReturn === 'string' && REFERENCE.test(r.opReturn), 'Missing or invalid settlement reference');

  check(Array.isArray(r.inputs) && r.inputs.length > 0 && r.inputs.length <= MAX_INPUTS, 'Invalid inputs');
  const seen = new Set<string>();
  let total = 0;
  for (const c of r.inputs) {
    onlyKeys(c, CASH_KEYS, 'input');
    check(typeof c.birthTxId === 'string' && TXID.test(c.birthTxId), 'Invalid input');
    const point = `${c.birthTxId.toLowerCase()}:${units(c.birthIndex, 0, 'input index')}`;
    check(!seen.has(point), 'An input is listed twice');
    seen.add(point);
    check(c.owner === r.sender, 'An input belongs to another key');
    total += units(c.value, 1, 'input value');
  }
  check(Number.isSafeInteger(total), 'Invalid inputs');

  check(Array.isArray(r.outputs) && r.outputs.length === 1, 'A payout pays exactly one recipient');
  const out = r.outputs[0];
  onlyKeys(out, new Set(['owner', 'value']), 'output');
  check(typeof out.owner === 'string' && out.owner !== r.sender, 'Invalid recipient');
  outputScript(coin, out.owner); // throws for an address of another chain
  const value = units(out.value, PAYOUT_MINIMUM, 'payout amount');

  // Safe's arithmetic: change it keeps pays for its own output; smaller change goes to the fee.
  const n = r.inputs.length;
  const minChange = DUST[coin]!;
  check(total >= value + payoutSize(n, 1) * FEE_RATE, 'The coins do not cover the payout and its fee');
  let fee = payoutSize(n, 2) * FEE_RATE;
  let change = total - value - fee;
  if (change < minChange) {
    // The engine pays without change only when the coins cover the net and the exact fee; any
    // other remainder would go to the miners.
    change = 0;
    fee = total - value;
    check(fee === payoutSize(n, 1) * FEE_RATE, 'The payout would give its change to the fee');
  }
  return {
    coin,
    request: r as SafeRequest,
    json: text.trim(),
    pay: {to: out.owner, value},
    reference: r.opReturn,
    fee,
    change,
  };
}

/**
 * Checks Safe's signed TX against the payout: the request's coins, each signed; the customer's
 * output; the change; the reference; and the fee, all to the unit.
 */
export function checkSignedPayout(hex: string, p: DealerPayout): {txid: string; fee: number} {
  const r = checkSignedTx(hex, p.request, p.coin, p.fee);
  check(r.fee === p.fee && r.change === p.change, `Signed TX differs from the payout: fee ${r.fee}, change ${r.change}`);
  return {txid: r.txid, fee: r.fee};
}
