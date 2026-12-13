import {bip143Digest, signBtcSegwitTransaction, legacyDigest, SegwitTx} from '../../src/coins/btc/segwit';
import {addressToScript} from '../../src/coins/address-script';
import {CoinType} from '../../src/coins/types';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';
import {hash160, doubleSha256} from '../../src/crypto/hash';
import {getPublicKey} from '../../src/crypto/keys';
import {verify} from '@noble/secp256k1';
import {pubKeyToBtcSegwitAddress, btcAddressPair, privateKeyToAddresses} from '../../src/crypto/address';
import {p2pkhScript} from '../../src/coins/utxo-common';

describe('BIP143 native P2WPKH example', () => {
  const pub = hexToBytes('025476c2e83188368da1ff3e292e7acafcdb3566bb0ad253f62fc70f07aeee6357');
  const tx: SegwitTx = {
    version: 1,
    inputs: [
      {txid: '9f96ade4b41d5433f4eda31e1738ec2b36f6e7d1420d94a6af99801a88f7f7ff', vout: 0, sequence: 0xffffffee},
      {txid: '8ac60eb9575db5b2d987e29f301b5b819ea83a5c6579d282d189cc04b8e151ef', vout: 1, sequence: 0xffffffff},
    ],
    outputs: [
      {value: 112340000, script: hexToBytes('76a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac')},
      {value: 223450000, script: hexToBytes('76a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac')},
    ],
    locktime: 17,
  };

  test('the public key hash is the one in the BIP', () => {
    expect(bytesToHex(hash160(pub))).toBe('1d0f172a0ecb48aee1be1f2687d2963ae33f71a1');
  });

  test('sigHash of input 1 matches the BIP', () => {
    const digest = bip143Digest(tx, 1, p2pkhScript(hash160(pub)), 600000000);
    expect(bytesToHex(digest)).toBe('c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670');
  });
});

describe('MyCoins BTC keys', () => {
  const key = hexToBytes('11'.repeat(32));
  const pub = getPublicKey(key, true);
  const h = bytesToHex(hash160(pub));
  const segwit = pubKeyToBtcSegwitAddress(pub);
  const pair = btcAddressPair(segwit)!;

  test('the BTC address is bc1q…, paired with the same key\'s 1…', () => {
    expect(privateKeyToAddresses(key)[CoinType.BTC]).toBe(segwit);
    expect(segwit).toMatch(/^bc1q[a-z0-9]{38}$/);
    expect(bytesToHex(addressToScript(CoinType.BTC, segwit))).toBe(`0014${h}`);
    expect(bytesToHex(addressToScript(CoinType.BTC, pair.legacy))).toBe(`76a914${h}88ac`);
    expect(btcAddressPair(pair.legacy)).toEqual(pair);
    expect(btcAddressPair('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toBeNull();
  });

  // Reads a BIP144 TX back: inputs (with scriptSig), outputs and witness stacks.
  function parse(hex: string) {
    const b = hexToBytes(hex);
    let p = 0;
    const u32 = () => { const v = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24); p += 4; return v >>> 0; };
    const vi = () => { const f = b[p++]; if (f < 0xfd) return f; if (f === 0xfd) { const v = b[p] | (b[p + 1] << 8); p += 2; return v; } throw new Error('big varint'); };
    const bytes = (n: number) => { const s = b.slice(p, p + n); p += n; return s; };
    const version = u32();
    const segwit = b[p] === 0 && b[p + 1] === 1;
    if (segwit) p += 2;
    const ins = Array.from({length: vi()}, () => ({prev: bytes(36), scriptSig: bytes(vi()), seq: u32()}));
    const outs = Array.from({length: vi()}, () => ({value: bytes(8), script: bytes(vi())}));
    const wits = segwit ? ins.map(() => Array.from({length: vi()}, () => bytes(vi()))) : ins.map(() => []);
    const locktime = u32();
    expect(p).toBe(b.length);
    return {version, segwit, ins, outs, wits, locktime};
  }

  const utxos = [
    {txid: 'aa'.repeat(32), vout: 0, value: 50_000, scriptPubKey: `0014${h}`},
    {txid: 'bb'.repeat(32), vout: 1, value: 70_000, scriptPubKey: `76a914${h}88ac`},
  ];
  const outputs = [
    {address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', value: 100_000},
    {address: segwit, value: 19_000},
  ];
  const scriptOf = (a: string) => addressToScript(CoinType.BTC, a);

  test('a mix of bc1q… and 1… coins: witness for the first, scriptSig for the second, both signatures valid', () => {
    const r = signBtcSegwitTransaction(utxos, outputs, key, pub, scriptOf);
    const t = parse(r.rawHex);
    expect(t.segwit).toBe(true);
    expect(t.ins[0].scriptSig.length).toBe(0);
    expect(t.wits[0].length).toBe(2);
    expect(bytesToHex(t.wits[0][1])).toBe(bytesToHex(pub));
    expect(t.ins[1].scriptSig.length).toBeGreaterThan(100);
    expect(t.wits[1].length).toBe(0);

    const tx: SegwitTx = {
      version: 2,
      inputs: utxos.map(u => ({txid: u.txid, vout: u.vout, sequence: 0xffffffff})),
      outputs: outputs.map(o => ({value: o.value, script: scriptOf(o.address)})),
      locktime: 0,
    };
    const fromDer = (sig: Uint8Array) => {
      // DER: 30 len 02 rlen r 02 slen s, then the sighash byte
      const rl = sig[3];
      const r = sig.slice(4, 4 + rl);
      const sl = sig[5 + rl];
      const s = sig.slice(6 + rl, 6 + rl + sl);
      const pad = (x: Uint8Array) => { const y = x[0] === 0 ? x.slice(1) : x; const o = new Uint8Array(32); o.set(y, 32 - y.length); return o; };
      expect(sig[sig.length - 1]).toBe(1);
      return new Uint8Array([...pad(r), ...pad(s)]);
    };
    const segwitDigest = bip143Digest(tx, 0, p2pkhScript(hash160(pub)), 50_000);
    expect(verify(fromDer(t.wits[0][0]), segwitDigest, pub, {prehash: false})).toBe(true);
    const ss = t.ins[1].scriptSig;
    const legacySig = ss.slice(1, 1 + ss[0]);
    expect(verify(fromDer(legacySig), legacyDigest(tx, 1, p2pkhScript(hash160(pub))), pub, {prehash: false})).toBe(true);
  });

  test('the txid is the hash without witness data', () => {
    const r = signBtcSegwitTransaction(utxos, outputs, key, pub, scriptOf);
    const t = parse(r.rawHex);
    const raw = hexToBytes(r.rawHex);
    // Strip marker+flag and witnesses: rebuild the legacy serialization from the parts.
    expect(t.segwit).toBe(true);
    const witnessStart = raw.length - 4 - t.wits.reduce((n, w) => n + 1 + w.reduce((m, it) => m + 1 + it.length, 0), 0);
    const legacy = new Uint8Array([...raw.slice(0, 4), ...raw.slice(6, witnessStart), ...raw.slice(raw.length - 4)]);
    expect(r.txid).toBe(bytesToHex(doubleSha256(legacy).reverse()));
  });

  test('only 1… coins: a plain legacy TX', () => {
    const r = signBtcSegwitTransaction([utxos[1]], outputs.slice(0, 1), key, pub, scriptOf);
    expect(parse(r.rawHex).segwit).toBe(false);
  });

  test('refuses coins of another key', () => {
    const other = [{...utxos[0], scriptPubKey: `0014${'00'.repeat(20)}`}];
    expect(() => signBtcSegwitTransaction(other, outputs, key, pub, scriptOf)).toThrow(/another key|belong/);
  });
});

test('with only 1… coins it signs byte-identically to the existing legacy signer', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {signBtcTransaction} = require('../../src/coins/utxo-common');
  const key = hexToBytes('22'.repeat(32));
  const pub = getPublicKey(key, true);
  const h = bytesToHex(hash160(pub));
  const ins = [
    {txid: 'cc'.repeat(32), vout: 2, value: 80_000, scriptPubKey: `76a914${h}88ac`},
    {txid: 'dd'.repeat(32), vout: 0, value: 30_000, scriptPubKey: `76a914${h}88ac`},
  ];
  const outs = [{address: '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', value: 90_000}];
  const scriptOf = (a: string) => addressToScript(CoinType.BTC, a);
  expect(signBtcSegwitTransaction(ins, outs, key, pub, scriptOf)).toEqual(
    signBtcTransaction(ins, outs, key, pub, scriptOf),
  );
});
