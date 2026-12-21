import {specialSwapAct} from '../../src/utils/swap-act';

describe('specialSwapAct', () => {
  test('999 funds the pool', () => {
    expect(specialSwapAct('1.00000999')).toBe('donate');
    expect(specialSwapAct('0.000009985')).toBe('donate'); // HALF_UP to ...999
  });
  test('111 and 222 are plain swaps since LPs were removed', () => {
    expect(specialSwapAct('66.60000111')).toBeNull();
    expect(specialSwapAct('5.00000222')).toBeNull();
  });
  test('ordinary amounts are swaps', () => {
    expect(specialSwapAct('10')).toBeNull();
    expect(specialSwapAct('')).toBeNull();
    expect(specialSwapAct('abc')).toBeNull();
  });
});
