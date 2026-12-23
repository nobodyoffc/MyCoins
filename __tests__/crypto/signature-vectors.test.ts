// Replays MySwap protocols/signature-vectors.json (copied to __tests__/api/fixtures/).
// The keys are the published secp256k1 test keys 1 to 5: anyone can spend from them, so
// never send coins to these addresses. Nothing here broadcasts.
import vectors from '../api/fixtures/signature-vectors.json';
import {publicKeyToAddresses, pubKeyToAddress} from '../../src/crypto/address';
import {getPublicKey} from '../../src/crypto/keys';
import {hexToBytes, bytesToHex} from '../../src/crypto/encoding';
import {addressToScript} from '../../src/coins/address-script';
import {signBchTransaction} from '../../src/coins/utxo-common';
import {CoinType} from '../../src/coins/types';

const coin = (network: string) => (network === 'FCH' ? CoinType.FCH : CoinType.BCH);

describe('signature vectors', () => {
  test.each(vectors.keys)('$role: one key, the same hash on FCH and BCH', k => {
    const pub = getPublicKey(hexToBytes(k.privateKey), true);
    expect(bytesToHex(pub)).toBe(k.publicKey);
    const addresses = publicKeyToAddresses(pub);
    expect(addresses[CoinType.FCH]).toBe(k.FCH);
    expect(addresses[CoinType.BCH]).toBe(k.BCH);
    expect(bytesToHex(addressToScript(CoinType.FCH, k.FCH))).toBe(k.script);
    expect(bytesToHex(addressToScript(CoinType.BCH, k.BCH))).toBe(k.script);
  });

  // The wallet's own signer must produce the vector's exact bytes for a MyCoins-style payment.
  const payments = vectors.cases.filter(c => c.name === 'schnorr-one-input');
  test.each(payments)('$network: the wallet signer reproduces $name', c => {
    expect(payments).toHaveLength(2);
    const parent = vectors.parents.find(p => p.network === c.network)!;
    const payer = vectors.keys.find(k => k.role === 'payer')!;
    const byScript = new Map(vectors.keys.map(k => [k.script, k[c.network as 'FCH' | 'BCH']]));
    const outputs = (c.expect.outputs ?? []).map(o => ({address: byScript.get(o.script)!, value: Number(o.amount)}));
    const result = signBchTransaction(
      [{txid: parent.txid, vout: 0, value: 100_000_000, scriptPubKey: payer.script}],
      outputs,
      hexToBytes(payer.privateKey),
      getPublicKey(hexToBytes(payer.privateKey), true),
      address => addressToScript(coin(c.network), address),
      0,
    );
    expect(result.rawHex).toBe(c.raw);
    expect(result.txid).toBe(c.txid);
    expect(pubKeyToAddress(getPublicKey(hexToBytes(payer.privateKey), true), coin(c.network))).toBe(
      payer[c.network as 'FCH' | 'BCH'],
    );
  });
});
