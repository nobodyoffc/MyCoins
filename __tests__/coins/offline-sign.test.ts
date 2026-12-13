import {
  buildSafeRequest,
  checkSignedTx,
  joinSignedParts,
  parseTx,
  qrChunks,
  orderSignedParts,
  canSignWithSafe,
  outputScript,
  SafeRequest,
} from '../../src/coins/offline-sign';
import {CoinType} from '../../src/coins/types';
import {bytesToHex, hexToBytes} from '../../src/crypto/encoding';

// Safe's BchTxTest: key 0x11…11, these two coins, 120000 sat to TO, change back.
const FROM = 'bitcoincash:qr78y59zz80dm3cwuk388r097pupwdguauvqmahfks';
const TO = 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';
const SAFE_SIGNED =
  '0200000002aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0100000064417a733253a546' +
  '3df6d7c9f63b2d61c7952ed6239e8cbe3fbe0c00a3884bbf51d124b34c24981acaf4acd31c4e63e1fa791f7499bf5a2c' +
  '635b26940da0bb65f3bc4121034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aaffffff' +
  'ffefcdab8967452301efcdab8967452301efcdab8967452301efcdab8967452301000000006441cba53e89cfab442187' +
  'a24eecb5931f6d6b26afec056de0f9540b23f10d7354f327b1deac65c67a7e620022a5b8c8e9067136bb4f2e6b7faad8' +
  'a46fb68a0a82404121034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aaffffffff02c0' +
  'd40100000000001976a91476a04053bda0a88bda5177b86a15c3b29f55987388acc8730000000000001976a914fc7250' +
  'a211deddc70ee5a2738de5f07817351cef88ac00000000';

const UTXOS = [
  {txid: 'a'.repeat(64), vout: 1, value: 100000},
  {txid: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', vout: 0, value: 50000},
];

function request(): {request: SafeRequest; json: string; maxFee: number} {
  return buildSafeRequest({
    coin: CoinType.BCH,
    fromAddress: FROM,
    toAddress: TO,
    amountSats: 120000,
    satPerByte: 1,
    utxos: UTXOS,
  });
}

describe('Safe offline signing', () => {
  test('only coins Safe signs', () => {
    expect(canSignWithSafe(CoinType.BCH)).toBe(true);
    expect(canSignWithSafe(CoinType.FCH)).toBe(true);
    expect(canSignWithSafe(CoinType.BTC)).toBe(false);
    expect(canSignWithSafe(CoinType.ETH)).toBe(false);
  });

  test('builds the request Safe reads', () => {
    const {request: r, json} = request();
    expect(r).toEqual({
      ver: '2',
      chain: 'BCH',
      sender: FROM,
      inputs: [
        {birthTxId: 'a'.repeat(64), birthIndex: 1, value: 100000, owner: FROM},
        {birthTxId: UTXOS[1].txid, birthIndex: 0, value: 50000, owner: FROM},
      ],
      outputs: [{owner: TO, value: 120000}],
      changeTo: FROM,
      feeRate: 0.00001,
    });
    expect(JSON.parse(json)).toEqual(r);
    console.log('MYCOINS_REQUEST=' + json);
  });

  test('refuses bad requests', () => {
    const base = {coin: CoinType.BCH, fromAddress: FROM, toAddress: TO, amountSats: 120000, satPerByte: 1, utxos: UTXOS};
    expect(() => buildSafeRequest({...base, toAddress: '1BpEi6DfDAUFd7GtittLSdBeYJvcoaVggu'})).toThrow();
    expect(() => buildSafeRequest({...base, toAddress: 'FEk41Kqjar45fLDriztUDTUkdki7mmcjWK'})).toThrow();
    expect(() => buildSafeRequest({...base, amountSats: 546})).toThrow(/dust/);
    expect(() => buildSafeRequest({...base, satPerByte: 51})).toThrow();
    expect(() => buildSafeRequest({...base, amountSats: 200000})).toThrow(/Insufficient/);
    expect(() => buildSafeRequest({...base, coin: CoinType.DOGE})).toThrow();
  });

  test('P2SH CashAddr pays a P2SH script', () => {
    expect(bytesToHex(outputScript(CoinType.BCH, 'bitcoincash:ppm2qsznhks23z7629mms6s4cwef74vcwvn0h829pq')))
      .toBe('a91476a04053bda0a88bda5177b86a15c3b29f55987387');
  });

  test("accepts Safe's signed TX for the request", () => {
    const {request: r, maxFee} = request();
    const res = checkSignedTx(SAFE_SIGNED, r, CoinType.BCH, maxFee);
    expect(res.fee).toBe(360);
    expect(res.change).toBe(29640);
    expect(res.txid).toBe(parseTx(hexToBytes(SAFE_SIGNED)).txid);
  });

  test('joins parts scanned from 400-character codes', () => {
    const parts = qrChunks(SAFE_SIGNED, 0, 400);
    expect(parts.length).toBe(2);
    expect(joinSignedParts(parts.slice(0, 1)).complete).toBe(false);
    const joined = joinSignedParts(parts);
    expect(joined.complete).toBe(true);
    expect(joined.hex).toBe(SAFE_SIGNED);
  });

  test('refuses a signed TX that differs from the request', () => {
    const {request: r, maxFee} = request();
    // recipient changed
    const otherTo = {...r, outputs: [{owner: FROM, value: 120000}]};
    expect(() => checkSignedTx(SAFE_SIGNED, otherTo, CoinType.BCH, maxFee)).toThrow(/pays/);
    // amount changed
    const otherAmount = {...r, outputs: [{owner: TO, value: 110000}]};
    expect(() => checkSignedTx(SAFE_SIGNED, otherAmount, CoinType.BCH, maxFee)).toThrow(/pays/);
    // other coins
    const otherIn = {...r, inputs: [r.inputs[1], r.inputs[0]]};
    expect(() => checkSignedTx(SAFE_SIGNED, otherIn, CoinType.BCH, maxFee)).toThrow(/coins/);
    // change elsewhere
    const otherChange = {...r, changeTo: TO};
    expect(() => checkSignedTx(SAFE_SIGNED, otherChange, CoinType.BCH, maxFee)).toThrow(/change/);
    // fee above the limit
    expect(() => checkSignedTx(SAFE_SIGNED, r, CoinType.BCH, 100)).toThrow(/fee/);
    // truncated
    expect(() => checkSignedTx(SAFE_SIGNED.slice(0, -2), r, CoinType.BCH, maxFee)).toThrow();
  });
});

describe('qrChunks defaults', () => {
  test('a small request is one code; a big one is several 400-char codes in order', () => {
    expect(qrChunks('x'.repeat(400))).toHaveLength(1);
    const big = Array.from({length: 1234}, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    const parts = qrChunks(big);
    expect(parts).toHaveLength(4);
    expect(parts.every(p => p.length <= 400)).toBe(true);
    expect(parts.join('')).toBe(big);
  });
});

describe('orderSignedParts', () => {
  test('finds the TX whatever order the code images were picked in', () => {
    const parts = qrChunks(SAFE_SIGNED, 0, 200);
    expect(parts.length).toBeGreaterThan(2);
    const shuffled = [parts[2], parts[0], ...parts.slice(3), parts[1]];
    const r = orderSignedParts(shuffled);
    expect(r.complete).toBe(true);
    expect(r.hex).toBe(SAFE_SIGNED);
  });

  test('pasted text with line breaks is joined', () => {
    const r = orderSignedParts([SAFE_SIGNED.slice(0, 60) + '\n' + SAFE_SIGNED.slice(60)]);
    expect(r).toEqual({hex: SAFE_SIGNED, complete: true});
  });

  test('a missing code stays incomplete', () => {
    const parts = qrChunks(SAFE_SIGNED, 0, 200);
    expect(orderSignedParts(parts.slice(1)).complete).toBe(false);
  });
});
