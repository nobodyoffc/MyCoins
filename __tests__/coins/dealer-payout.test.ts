import vectors from '../api/fixtures/payout-vectors.json';
import {CoinType} from '../../src/coins/types';
import {checkSignedPayout, parsePayout, payoutSize} from '../../src/coins/dealer-payout';
import {opReturnScript, parseTx, satPerByteToCoinPerKb} from '../../src/coins/offline-sign';
import {pubKeyToAddress} from '../../src/crypto/address';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';

// Published test keys (MySwap protocols/payout-vectors.json): never fund them.
const DEALER = hexToBytes(vectors.dealer.publicKey);
// The customer is private key 1: the generator point.
const CUSTOMER = hexToBytes('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');

type Case = (typeof vectors.cases)[number];

function coinOf(c: Case): CoinType.FCH | CoinType.BCH {
  return c.network === 'FCH' ? CoinType.FCH : CoinType.BCH;
}

/** The Safe request the dealer engine writes for a vector payout. */
function request(c: Case): any {
  const coin = coinOf(c);
  const sender = pubKeyToAddress(DEALER, coin);
  const parent = parseTx(hexToBytes(vectors.parents.find(p => p.network === c.network)!.raw));
  const tx = parseTx(hexToBytes(c.raw));
  const reference = c.outputs[c.outputs.length - 1].script;
  expect(reference.startsWith('6a40')).toBe(true);
  return {
    ver: '2',
    chain: c.network,
    sender,
    inputs: tx.inputs.map(i => ({
      birthTxId: i.txid,
      birthIndex: i.vout,
      value: parent.outputs[i.vout].value,
      owner: sender,
    })),
    outputs: [{owner: pubKeyToAddress(CUSTOMER, coin), value: Number(c.outputs[0].amount)}],
    changeTo: sender,
    feeRate: satPerByteToCoinPerKb(1),
    opReturn: new TextDecoder().decode(hexToBytes(reference.slice(4))),
  };
}

function parse(c: Case, r = request(c)) {
  return parsePayout(JSON.stringify(r), {coin: coinOf(c), address: r.sender});
}

describe('dealer payouts signed in Safe', () => {
  test.each(vectors.cases.map(c => [`${c.network} ${c.name}`, c] as const))(
    'accepts the engine payout %s to the unit',
    (_name, c) => {
      const p = parse(c);
      expect(p.fee).toBe(Number(c.fee));
      expect(p.fee).toBe(payoutSize(Number(c.inputs), c.outputs.length - 1));
      expect(p.change).toBe(c.outputs.length === 3 ? Number(c.outputs[1].amount) : 0);
      expect(checkSignedPayout(c.raw, p)).toEqual({txid: c.txid, fee: Number(c.fee)});
    },
  );

  test('writes the reference as Safe does: OP_RETURN pushing 64 bytes of text', () => {
    const c = vectors.cases[0];
    expect(bytesToHex(opReturnScript(request(c).opReturn))).toBe(c.outputs[2].script);
  });

  test('refuses a signed TX that differs from the payout', () => {
    const c = vectors.cases[0];
    const p = parse(c);
    const other = {...request(c), opReturn: 'ab'.repeat(32)};
    expect(() => checkSignedPayout(c.raw, parse(c, other))).toThrow(/other data/);
    const more = {...request(c)};
    more.outputs = [{...more.outputs[0], value: more.outputs[0].value + 1}];
    expect(() => checkSignedPayout(c.raw, parse(c, more))).toThrow();
    // Change that differs by a unit means a different fee.
    expect(() => checkSignedPayout(c.raw, {...p, change: p.change - 1})).toThrow();
    // Another payout's signed TX.
    expect(() => checkSignedPayout(vectors.cases[2].raw, p)).toThrow(/different coins/);
  });

  test('refuses a request that is not exactly an engine payout', () => {
    const c = vectors.cases[0];
    const base = request(c);
    const refused = (r: any, why: RegExp, sender = base.sender, coin: CoinType = CoinType.FCH) =>
      expect(() => parsePayout(JSON.stringify(r), {coin, address: sender})).toThrow(why);
    refused(base, /another key/, pubKeyToAddress(CUSTOMER, CoinType.FCH));
    refused(base, /FCH payout/, base.sender, CoinType.BCH);
    refused({...base, opReturn: 'AB'.repeat(32)}, /reference/);
    refused({...base, opReturn: undefined}, /reference/);
    refused({...base, feeRate: satPerByteToCoinPerKb(2)}, /1 unit per byte/);
    refused({...base, changeTo: base.outputs[0].owner}, /Change must return/);
    refused({...base, outputs: [...base.outputs, base.outputs[0]]}, /exactly one recipient/);
    refused({...base, outputs: [{...base.outputs[0], value: 545}]}, /payout amount/);
    refused({...base, inputs: [base.inputs[0], base.inputs[0]]}, /twice/);
    refused({...base, inputs: [{...base.inputs[0], owner: base.outputs[0].owner}]}, /another key/);
    refused({...base, prevTxs: {}}, /Unexpected field/);
    refused({...base, outputs: [{...base.outputs[0], value: 1_000_000}]}, /do not cover/);
    // Leftover of 999 after a change-sized fee: Safe would give it to the miners.
    const coin = base.inputs[0].value;
    refused({...base, outputs: [{...base.outputs[0], value: coin - payoutSize(1, 2) - 999}]}, /to the fee/);
  });

  test('keeps change from the smallest output Safe makes', () => {
    const c = vectors.cases[0];
    const base = request(c);
    const coin = base.inputs[0].value;
    const p = parse(c, {...base, outputs: [{...base.outputs[0], value: coin - payoutSize(1, 2) - 1000}]});
    expect(p.change).toBe(1000);
    const b = vectors.cases[3];
    const bch = request(b);
    const q = parse(b, {...bch, outputs: [{...bch.outputs[0], value: bch.inputs[0].value - payoutSize(1, 2) - 546}]});
    expect(q.change).toBe(546);
  });
});
