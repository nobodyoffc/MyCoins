import { marker } from '../../src/api/swap-hall';
import vectors from './fixtures/wallet-status-vectors.json';

// Copy of MySwap protocols/wallet-status-vectors.json: shared MySwap/1 settlement references.
describe('wallet status vectors', () => {
  it('has all seven assets', () => {
    expect(vectors.vectors).toHaveLength(7);
  });
  it.each(vectors.vectors.map(v => [v.asset, v] as const))('matches %s references', (_asset, v) => {
    const id = [v.dealerSid, v.asset, v.txid, v.selector].join('|');
    expect(marker(id, 'pay')).toBe(v.pay);
    expect(marker(id, 'hold')).toBe(v.hold);
    expect(marker(id, 'refund')).toBe(v.refund);
  });
});
