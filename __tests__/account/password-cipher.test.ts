import {parsePasswordCipher, decryptPrikeyCipher, KDF_ARGON2ID, KDF_SHA256_IV} from '../../src/account/password-cipher';
import {encryptToHex} from '../../src/crypto/aes';
import {deriveSymkey} from '../../src/account/account';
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
