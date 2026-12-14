import {detectPrikeyFormat} from '../../src/utils/prikey-format';

describe('detectPrikeyFormat', () => {
  it('recognises a hex prikey, with or without 0x', () => {
    const hex = 'a'.repeat(64);
    expect(detectPrikeyFormat(hex)).toBe('hex');
    expect(detectPrikeyFormat(`  0x${hex.toUpperCase()}\n`)).toBe('hex');
  });

  it('recognises WIF prikeys', () => {
    // Bitcoin wiki examples: uncompressed (5…) and compressed (K…/L…).
    expect(detectPrikeyFormat('5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ')).toBe('wif');
    expect(detectPrikeyFormat('KwdMAjGmerYanjeui5SHS7JkmpZvVipYvB2LJGU1ZxJwYvP98617')).toBe('wif');
  });

  it('recognises a key cipher JSON', () => {
    expect(detectPrikeyFormat(' {"iv":"00","cipher":"AA=="}')).toBe('cipher');
  });

  it('returns null for anything else', () => {
    expect(detectPrikeyFormat('')).toBeNull();
    expect(detectPrikeyFormat('a'.repeat(63))).toBeNull();
    expect(detectPrikeyFormat('02' + 'a'.repeat(64))).toBeNull();
    expect(detectPrikeyFormat('hello world')).toBeNull();
  });
});
