import {parsePasswordCipher, decryptPrikeyCipher, KDF_ARGON2ID, KDF_SHA256_IV} from '../../src/account/password-cipher';
import {encryptToHex} from '../../src/crypto/aes';
import {createAccount, deriveSymkey} from '../../src/account/account';
import {KeyManager} from '../../src/account/key-manager';
import {KeystoreManager} from '../../src/account/keystore';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';

const PRIKEY = 'a048f6c843f92bfe036057f7fc2bf2c27353c624cf7ad97e98ed41432f700575';
const PASSWORD = 'test-pass 密码';

// Made by FC-JDK's Encryptor(FC_AesGcm256_No1_NrC7) with Kdf.Argon2id_No1_NrC7 and
// encryptByPassword, as Freer's Backup Prikey page does, then toJson() (Gson
// writes "=" as =).
const FREER_HEX = String.raw`{"type":"Password","alg":"AesGcm256@No1_NrC7","kdf":"Argon2id@No1_NrC7","cipher":"Y6vGa8Ht0c59uyDz9hqMWQY8UHo+VZCS0pDWilAWJ4oaVYcEcw1uScjMgmQJIME9","iv":"8e00cdf4c7ee18e3b9b62a5a"}`;
// The same with Freer's Base58 box ticked: the plaintext is the WIF text.
const FREER_WIF = String.raw`{"type":"Password","alg":"AesGcm256@No1_NrC7","kdf":"Argon2id@No1_NrC7","cipher":"8FnBNsO/jQ80QP4yOmsoOPVLr+nvUiQp00QZvs1ua3k2ATDP3FO+HiHNhi1Juo9T0SngODIByRwShtXBSn0yGVqZVa0=","iv":"09a277b4aef6006d04d468ce"}`;

/** MyCoins' own Copy Cipher output (BackupKeyModal): Sha256Iv, no kdf field. */
function myCoinsCipher(password: string): string {
  const enc = encryptToHex(hexToBytes(PRIKEY), deriveSymkey(password));
  return JSON.stringify({
    type: 'Password',
    alg: 'AesGcm256@No1_NrC7',
    cipher: btoa(String.fromCharCode(...hexToBytes(enc.ciphertext))),
    keyName: 'abc',
    iv: enc.iv,
  });
}

describe('prikey cipher from a backup page', () => {
  test('Freer Argon2id cipher of the raw prikey', async () => {
    const c = parsePasswordCipher(FREER_HEX);
    expect(c.kdf).toBe(KDF_ARGON2ID);
    const progress: number[] = [];
    const key = await decryptPrikeyCipher(c, PASSWORD, p => progress.push(p));
    expect(bytesToHex(key)).toBe(PRIKEY);
    expect(progress.length).toBeGreaterThan(0);
  }, 120000);

  test('Freer Argon2id cipher of the WIF text', async () => {
    const key = await decryptPrikeyCipher(parsePasswordCipher(FREER_WIF), PASSWORD);
    expect(bytesToHex(key)).toBe(PRIKEY);
  }, 120000);

  // A wrong password fails in the same AES-GCM check whatever the kdf, so it's
  // tested here, without another 40-second Argon2id run.
  test('MyCoins cipher (no kdf field) still opens', async () => {
    const c = parsePasswordCipher(myCoinsCipher(PASSWORD));
    expect(c.kdf).toBe(KDF_SHA256_IV);
    expect(bytesToHex(await decryptPrikeyCipher(c, PASSWORD))).toBe(PRIKEY);
    await expect(decryptPrikeyCipher(c, 'wrong')).rejects.toThrow('wrong password');
  });

  test('kinds this app cannot open are named, not called a wrong password', () => {
    expect(() => parsePasswordCipher('{"iv":"00","cipher":"AA==","kdf":"Scrypt@X"}')).toThrow(
      'Unsupported key derivation "Scrypt@X"',
    );
    expect(() => parsePasswordCipher('{"iv":"00","cipher":"AA==","alg":"ChaCha20@No1_NrC7"}')).toThrow(
      'Unsupported cipher algorithm',
    );
    expect(() => parsePasswordCipher('{"iv":"00","cipher":"AA==","type":"AsyOneWay"}')).toThrow(
      'Unsupported cipher type',
    );
    expect(() => parsePasswordCipher('not json')).toThrow('Invalid JSON format');
  });
});

/** Safe's export text, with the cipher as fc_ajdk's CryptoDataByte bundle. */
function safeExport(prefixHex: string, cipherJson: string, id = 'FEk41Kqjar45fLDriztUDTUkdki7mmcjWK') {
  const {iv, cipher} = JSON.parse(cipherJson);
  const prikeyCipher = btoa(String.fromCharCode(...hexToBytes(prefixHex + iv)) + atob(cipher));
  const hint = {hint: '应用密码无法显示，请妥善保管', time: '2026-01-01 00:00:00'};
  const header = {alg: 'AesGcm256@No1_NrC7', items: 1, tClass: 'KeyInfo', time: '2026-01-01 00:00:00'};
  const key = {label: 'a "}{" label', prikeyCipher, saveTime: '26-01-01 00:00', id};
  return [hint, header, key].map(o => JSON.stringify(o, null, 2)).join('\n\n');
}

describe('Safe key export', () => {
  const ALG = '76f7b226a8b3';

  test('Argon2id bundle (type 4, kdf 2)', async () => {
    const c = parsePasswordCipher(safeExport(ALG + '0402', FREER_HEX));
    expect(c.kdf).toBe(KDF_ARGON2ID);
    expect(c.fid).toBe('FEk41Kqjar45fLDriztUDTUkdki7mmcjWK');
    expect(bytesToHex(await decryptPrikeyCipher(c, PASSWORD))).toBe(PRIKEY);
  }, 120000);

  test('Sha256Iv bundle, and an old one that names no kdf', async () => {
    for (const prefix of [ALG + '0401', ALG + '03', '00000000000303']) {
      const c = parsePasswordCipher(safeExport(prefix, myCoinsCipher(PASSWORD)));
      expect(bytesToHex(await decryptPrikeyCipher(c, PASSWORD))).toBe(PRIKEY);
    }
  });

  test('the key object alone, as one QR code carries it', () => {
    const text = safeExport(ALG + '0402', FREER_HEX);
    expect(parsePasswordCipher(text.slice(text.lastIndexOf('\n\n'))).kdf).toBe(KDF_ARGON2ID);
  });

  test('what cannot be opened is named', () => {
    const one = safeExport(ALG + '0402', FREER_HEX);
    expect(() => parsePasswordCipher(one + one)).toThrow('holds 2 keys');
    expect(() => parsePasswordCipher(one.slice(0, -5))).toThrow('Invalid JSON format');
    expect(() => parsePasswordCipher(safeExport(ALG + '0409', FREER_HEX))).toThrow('Unsupported key derivation');
    expect(() => parsePasswordCipher(safeExport(ALG + '00', FREER_HEX))).toThrow('Unsupported cipher type');
    expect(() => parsePasswordCipher(safeExport('76f7b226a8b40402', FREER_HEX))).toThrow('Unsupported cipher algorithm');
    expect(() => parsePasswordCipher('{"prikeyCipher":"dveyJqizBAI="}')).toThrow('cut short');
  });

  test('KeyManager checks the key against the FID in the backup', async () => {
    const files = new Map<string, string>();
    const km = new KeyManager(
      new KeystoreManager({
        read: async p => files.get(p) ?? null,
        write: async (p, d) => {
          files.set(p, d);
        },
        exists: async p => files.has(p),
        delete: async p => {
          files.delete(p);
        },
        listFiles: async () => [],
      }),
    );
    await km.loadAccount(createAccount('acc'));
    const cipher = myCoinsCipher(PASSWORD);
    await expect(km.importKeyCipher(safeExport(ALG + '0401', cipher, 'Fother'), PASSWORD)).rejects.toThrow(
      'The backup says Fother',
    );
    expect(km.listKeys()).toHaveLength(0);
    const entry = await km.importKeyCipher(safeExport(ALG + '0401', cipher), PASSWORD);
    expect(entry.id).toBe('FEk41Kqjar45fLDriztUDTUkdki7mmcjWK');
  });
});
