import bs58check from 'bs58check';
import {CoinType} from '../../src/coins/types';
import {addressToScript, decodeSegwitAddress, encodeSegwitAddress} from '../../src/coins/address-script';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';

const HASH = '751e76e8199196d454941c45d1b3a323f1433bd6';
const b58 = (version: number, hashHex = HASH) =>
  bs58check.encode(Uint8Array.from([version, ...hexToBytes(hashHex)]));
const script = (coin: CoinType, a: string) => bytesToHex(addressToScript(coin, a));

describe('BTC', () => {
  test('1… pays the key hash', () => {
    expect(script(CoinType.BTC, b58(0x00))).toBe(`76a914${HASH}88ac`);
  });

  test('3… pays the script hash, not a key hash (the bug that burned coins)', () => {
    expect(script(CoinType.BTC, b58(0x05))).toBe(`a914${HASH}87`);
  });

  test('BIP173: P2WPKH, either case', () => {
    expect(script(CoinType.BTC, 'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4')).toBe(`0014${HASH}`);
    expect(script(CoinType.BTC, 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).toBe(`0014${HASH}`);
  });

  test('BIP173: P2WSH', () => {
    expect(script(CoinType.BTC, 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3')).toBe(
      '00201863143c14c5166804bd19203356da136c985678cd4d27a1b8c6329604903262',
    );
  });

  test('Taproot (bc1p…, a valid BIP350 address) is refused: not supported', () => {
    expect(decodeSegwitAddress('bc', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0')).not.toBeNull();
    expect(() =>
      addressToScript(CoinType.BTC, 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'),
    ).toThrow(/Taproot/);
  });

  test('refuses bad checksums, mixed case, the wrong checksum kind and other coins', () => {
    const bad = [
      'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5', // checksum
      'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kV8f3t4', // mixed case
      'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh', // v0 with a Bech32m checksum (BIP350)
      'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', // testnet
      b58(0x1e), // DOGE
      b58(0x23), // FCH
      b58(0x30), // LTC
      b58(0x00).slice(0, -1), // cut short
      'not an address',
    ];
    for (const a of bad) expect(() => addressToScript(CoinType.BTC, a)).toThrow();
  });

  test('Bech32 round trip of a key hash', () => {
    const a = encodeSegwitAddress('bc', 0, hexToBytes(HASH));
    expect(a).toBe('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
    expect(bytesToHex(decodeSegwitAddress('bc', a)!.program)).toBe(HASH);
  });
});

describe('DOGE, FCH, BCH', () => {
  test('DOGE D… and 9…/A…', () => {
    expect(script(CoinType.DOGE, b58(0x1e))).toBe(`76a914${HASH}88ac`);
    expect(script(CoinType.DOGE, b58(0x16))).toBe(`a914${HASH}87`);
    expect(() => addressToScript(CoinType.DOGE, b58(0x00))).toThrow();
    expect(() => addressToScript(CoinType.DOGE, b58(0x05))).toThrow();
  });

  test('FCH F… and 3…', () => {
    expect(script(CoinType.FCH, b58(0x23))).toBe(`76a914${HASH}88ac`);
    expect(script(CoinType.FCH, b58(0x05))).toBe(`a914${HASH}87`);
    expect(() => addressToScript(CoinType.FCH, b58(0x00))).toThrow();
  });

  test('BCH CashAddr only', () => {
    expect(() => addressToScript(CoinType.BCH, b58(0x00))).toThrow();
    expect(() => addressToScript(CoinType.BCH, 'bitcoincash:qr78y59zz80dm3cwuk388r097pupwdguauvqmahfkx')).toThrow();
    expect(script(CoinType.BCH, 'bitcoincash:qr78y59zz80dm3cwuk388r097pupwdguauvqmahfks')).toMatch(/^76a914[0-9a-f]{40}88ac$/);
  });
});

describe('builders pay what the address says', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {buildBtcTransaction} = require('../../src/coins/btc/tx-builder');
  const {buildDogeTransaction} = require('../../src/coins/doge/tx-builder');
  const {parseTx} = require('../../src/coins/offline-sign');
  const {getPublicKey} = require('../../src/crypto/keys');
  const {hash160} = require('../../src/crypto/hash');
  const key = hexToBytes('11'.repeat(32));
  const myHash = bytesToHex(hash160(getPublicKey(key, true)));
  // BTC coins carry their script (send-service tags them); this one is on the key's 1… address.
  const utxos = [{txid: 'ab'.repeat(32), vout: 0, value: 10_000_000, scriptPubKey: `76a914${myHash}88ac`}];
  const outScripts = (hex: string) => parseTx(hexToBytes(hex)).outputs.map((o: any) => bytesToHex(o.script));

  test('BTC to 3… and bc1q…; change back to the 1… address', () => {
    for (const [to, want] of [
      [b58(0x05), `a914${HASH}87`],
      ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', `0014${HASH}`],
    ]) {
      const r = buildBtcTransaction({
        utxos, recipients: [{address: to, value: 100_000}],
        changeAddress: b58(0x00, myHash), feeRate: 2, privateKey: key,
      });
      expect(outScripts(r.rawHex)).toEqual([want, `76a914${myHash}88ac`]);
    }
  });

  test('BTC refuses an LTC or a Taproot address instead of building the TX', () => {
    for (const to of [b58(0x30), 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0']) {
      expect(() =>
        buildBtcTransaction({
          utxos, recipients: [{address: to, value: 100_000}],
          changeAddress: b58(0x00, myHash), feeRate: 2, privateKey: key,
        }),
      ).toThrow();
    }
  });

  test('DOGE to a 9…/A… address pays the script hash', () => {
    const r = buildDogeTransaction({
      utxos: [{txid: 'cd'.repeat(32), vout: 1, value: 1_000_000_000}],
      recipients: [{address: b58(0x16), value: 200_000_000}],
      changeAddress: b58(0x1e, myHash), feeRate: 1000, privateKey: key,
    });
    expect(outScripts(r.rawHex)[0]).toBe(`a914${HASH}87`);
  });
});
