import {reviewSignedTx} from '../../src/coins/signed-import';
import {CoinType} from '../../src/coins/types';

// The rehearsal's first real payout: signed in Safe from the engine's request, broadcast on BCH.
const PAYOUT =
  '0200000001fa80c7eb601591eb65923edbf42107358ec2f276053e0074110c2f4b3c0fe52e000000006441c543838169b8eae58c5beb42931f5aa1593705d55daf3993f4279a4ff7f1eb40bc5117a947fba9aa287149b183ac32c8c1b56e9dc139a434f7fc25cbef876c89412102068a40c8584750e8044e59efe8265b35e29eb2adf1721f9a15585cb595b86184ffffffff0368110000000000001976a914c8b33d06eb533b4277ccde8c2ee85ff622c7896e88ac12740100000000001976a9148d721ef5fcae742dd85940a326f4c5352179812c88ac0000000000000000426a403864326163613834386366643636666338343739383864633265333138316666303739346432616662303936656235306266353539333136326135643734663400000000';
const DEALER = 'bitcoincash:qzxhy8h4ljh8gtwct9q2xfh5c56jz7vp9sdk6ymw36';
const COIN = {txid: '2ee50f3c4b2f0c1174003e0576f2c28e350721f4db3e9265eb911560ebc780fa', vout: 0, value: 100000};
const ctx = {coin: CoinType.BCH, address: DEALER, coins: [COIN]};

describe('reviewSignedTx', () => {
  it('shows every output, the data and the fee of a Safe-signed payout', () => {
    const r = reviewSignedTx(PAYOUT, ctx);
    expect(r.txid).toBe('3671297d46c6577ef0d3e133e0833882e9173109a84aa907a5c3dd3096cdf3be');
    expect(r.outputs).toEqual([
      {to: 'bitcoincash:qrytx0gxadfnksnhen0gcthgtlmz93ufdcxaywzh9w', value: 4456, self: false},
      {to: DEALER, value: 95250, self: true},
    ]);
    expect(r.data).toBe('8d2aca848cfd66fc847988dc2e3181ff0794d2afb096eb50bf5593162a5d74f4');
    expect(r.fee).toBe(294);
    expect(r.sent).toBe(4456);
  });

  it('refuses a coin that is not an unspent coin of this key', () => {
    expect(() => reviewSignedTx(PAYOUT, {...ctx, coins: []})).toThrow('not an unspent coin');
    expect(() => reviewSignedTx(PAYOUT, {...ctx, coins: [{...COIN, vout: 1}]})).toThrow('not an unspent coin');
  });

  it('computes the fee from the listed value, and refuses one above what Safe signs', () => {
    expect(() => reviewSignedTx(PAYOUT, {...ctx, coins: [{...COIN, value: 99000}]})).toThrow('spends more');
    expect(() => reviewSignedTx(PAYOUT, {...ctx, coins: [{...COIN, value: 10_000_000}]})).toThrow('Unexpected fee');
  });

  it('refuses an unsigned input, other chains and text that is not a transaction', () => {
    // Empty the unlocking script: length byte 0x64 and its 100 bytes.
    const start = PAYOUT.indexOf('6441c543');
    const unsigned = PAYOUT.slice(0, start) + '00' + PAYOUT.slice(start + 2 + 200);
    expect(() => reviewSignedTx(unsigned, ctx)).toThrow('unsigned input');
    expect(() => reviewSignedTx(PAYOUT, {...ctx, coin: CoinType.BTC})).toThrow('Only FCH and BCH');
    expect(() => reviewSignedTx('{"ver":"2"}', ctx)).toThrow('Not a transaction');
  });

  it('marks change only for this key', () => {
    const other = 'bitcoincash:qrytx0gxadfnksnhen0gcthgtlmz93ufdcxaywzh9w';
    expect(() => reviewSignedTx(PAYOUT, {...ctx, address: other})).not.toThrow();
    const r = reviewSignedTx(PAYOUT, {...ctx, address: other});
    expect(r.outputs.map(o => o.self)).toEqual([true, false]);
  });
});
