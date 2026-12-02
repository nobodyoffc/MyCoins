import {
  mnemonicToEntropy,
  entropyToMnemonic,
  mnemonicToSeed,
  normalizeMnemonic,
  bip32PrivateKey,
  parseBip32Path,
  formatBip32Path,
  bip32PathFor,
  toEip55,
  Bip39Error,
} from '../../src/crypto/bip39';
import {BIP39_ENGLISH} from '../../src/crypto/bip39-words';
import {CoinType, pubKeyToAddress} from '../../src/crypto/address';
import {getPublicKey} from '../../src/crypto/keys';
import {bytesToHex} from '../../src/crypto/encoding';

// The published vectors Freer and Safe pin too (Android MnemonicTest,
// Swift MnemonicTests, Safe for Mac MnemonicSmoke).
const ABOUT =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

async function pubkeyAt(path: string): Promise<Uint8Array> {
  const seed = await mnemonicToSeed(ABOUT);
  return getPublicKey(bip32PrivateKey(seed, parseBip32Path(path)), true);
}

describe('BIP39', () => {
  test('word list', () => {
    expect(BIP39_ENGLISH.length).toBe(2048);
    expect(new Set(BIP39_ENGLISH).size).toBe(2048);
  });

  test('seed matches the BIP39 vector', async () => {
    expect(bytesToHex(await mnemonicToSeed(ABOUT, 'TREZOR'))).toBe(
      'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04',
    );
  });

  test('messy whitespace and case give the same seed', async () => {
    const messy =
      '  Abandon abandon\nabandon  abandon abandon abandon abandon abandon abandon abandon abandon ABOUT \n';
    expect(normalizeMnemonic(messy)).toBe(ABOUT);
    expect(bytesToHex(await mnemonicToSeed(messy, 'x'))).toBe(bytesToHex(await mnemonicToSeed(ABOUT, 'x')));
  });

  test('checksum, unknown word and word count are reported', () => {
    expect(mnemonicToEntropy(ABOUT).length).toBe(16);
    const kind = (phrase: string) => {
      try {
        mnemonicToEntropy(phrase);
        return 'none';
      } catch (e) {
        return (e as Bip39Error).kind;
      }
    };
    expect(kind(ABOUT.replace('about', 'abandon'))).toBe('checksum');
    expect(kind(ABOUT.replace('about', 'aboutt'))).toBe('unknownWord');
    expect(kind('abandon abandon about')).toBe('wordCount');
  });

  test('every length round-trips', () => {
    for (let len = 16; len <= 32; len += 4) {
      const entropy = Uint8Array.from({length: len}, (_, i) => (i * 37 + len) & 0xff);
      const phrase = entropyToMnemonic(entropy);
      expect(phrase.split(' ').length).toBe((len * 3) / 4);
      expect(bytesToHex(mnemonicToEntropy(phrase))).toBe(bytesToHex(entropy));
    }
    expect(entropyToMnemonic(new Uint8Array(32))).toBe(Array(23).fill('abandon').join(' ') + ' art');
  });
});

describe('BIP32 addresses MyCoins uses', () => {
  test('BIP44 BTC', async () => {
    expect(pubKeyToAddress(await pubkeyAt("m/44'/0'/0'/0/0"), CoinType.BTC)).toBe(
      '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA',
    );
  });

  test('ETH, in EIP-55 case', async () => {
    expect(toEip55(pubKeyToAddress(await pubkeyAt("m/44'/60'/0'/0/0"), CoinType.ETH))).toBe(
      '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    );
    expect(toEip55('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed')).toBe(
      '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
    );
  });

  test('DOGE', async () => {
    expect(pubKeyToAddress(await pubkeyAt("m/44'/3'/0'/0/0"), CoinType.DOGE)).toBe(
      'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC',
    );
  });

  test('paths', () => {
    const path = parseBip32Path("m/44'/0h/7H/0/12");
    expect(formatBip32Path(path)).toBe("m/44'/0'/7'/0/12");
    expect(formatBip32Path(parseBip32Path('m/44’/0′/0\''))).toBe("m/44'/0'/0'");
    expect(formatBip32Path(bip32PathFor("m/44'/60'/i'/0/0", 3))).toBe("m/44'/60'/3'/0/0");
    expect(formatBip32Path(bip32PathFor("m/0'/0", 9))).toBe("m/0'/0/9");
    for (const bad of ["44'/0'", "m/44'//0", 'm/2147483648', 'm/-1']) {
      expect(() => parseBip32Path(bad)).toThrow();
    }
  });
});
