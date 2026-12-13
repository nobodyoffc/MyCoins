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
    expect(canSignWithSafe(CoinType.BTC)).toBe(true);
    expect(canSignWithSafe(CoinType.DOGE)).toBe(false);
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

// Safe's BtcTxTest: key 0x11…11 spends two bc1q coins to three recipients, change back.
describe('Safe offline signing, BTC (bc1q)', () => {
  const BTC_FROM = 'bc1ql3e9pgs3mmwuwrh95fecme0s0qtn2880lsvsd5';
  const BTC_SPK = '0014fc7250a211deddc70ee5a2738de5f07817351cef';
  const BTC_SIGNED =
    '02000000000102aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0100000000ffffffffefcdab8967452301' +
    'efcdab8967452301efcdab8967452301efcdab89674523010000000000ffffffff0460ea000000000000160014751e76e8199196d4' +
    '54941c45d1b3a323f1433bd6204e0000000000001976a91477bff20c60e522dfaa3350c39b030a5d004e839a88ac30750000000000' +
    '0017a914b472a266d0bd89c13706a4132ccfb16f7c3b9fcb872d9b000000000000160014fc7250a211deddc70ee5a2738de5f07817' +
    '351cef02473044022046fde6ecf10307ad8a46e23d3e3d7dac3b1568a722e4c4b73932aa1ac0a29d1c022022ca0b62e78c34a7002f' +
    'e8f4735cfb708940c911f35816177dca8d7f44e519770121034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704' +
    '075871aa0247304402204379bae82d9ed1cf26f2c91c0a05e0ff0f77046720094cd8cd353023801322ea02200f7e7f1073dc47ebdf' +
    'd252c4a85cfaab5b748c7400b895139033c4c8dddd681a0121034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b7' +
    '04075871aa00000000';
  const BTC_REQUEST: SafeRequest = {
    ver: '2',
    chain: 'BTC',
    sender: BTC_FROM,
    inputs: [
      {birthTxId: 'a'.repeat(64), birthIndex: 1, value: 100000, owner: BTC_FROM},
      {birthTxId: UTXOS[1].txid, birthIndex: 0, value: 50000, owner: BTC_FROM},
    ],
    outputs: [
      {owner: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', value: 60000},
      {owner: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', value: 20000},
      {owner: '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', value: 30000},
    ],
    changeTo: BTC_FROM,
    feeRate: 0.00001,
  };

  test("parses Safe's SegWit TX; the txid leaves the witnesses out", () => {
    const tx = parseTx(hexToBytes(BTC_SIGNED));
    expect(tx.txid).toBe('9325f492b29f83affbc4e3b882e391e417d39f73a1df6fd2a3e0d4207560735e');
    expect(tx.inputs.map(i => i.witness.length)).toEqual([2, 2]);
    expect(tx.outputs.map(o => o.value)).toEqual([60000, 20000, 30000, 39725]);
    expect(joinSignedParts(qrChunks(BTC_SIGNED)).complete).toBe(true);
  });

  test("accepts Safe's signed TX for the request", () => {
    const r = checkSignedTx(BTC_SIGNED, BTC_REQUEST, CoinType.BTC, 275 + 546);
    expect(r).toEqual({
      txid: '9325f492b29f83affbc4e3b882e391e417d39f73a1df6fd2a3e0d4207560735e',
      fee: 275,
      change: 39725,
    });
  });

  test('refuses an unsigned or altered TX', () => {
    const tx = parseTx(hexToBytes(BTC_SIGNED));
    // The same TX without witnesses: legacy form, inputs unsigned.
    const stripped =
      BTC_SIGNED.slice(0, 8) +
      BTC_SIGNED.slice(12, BTC_SIGNED.indexOf('0247304402204', 0)) +
      '00000000';
    expect(parseTx(hexToBytes(stripped)).txid).toBe(tx.txid);
    expect(() => checkSignedTx(stripped, BTC_REQUEST, CoinType.BTC, 1000)).toThrow('unsigned input');
    const other = {...BTC_REQUEST, outputs: [{...BTC_REQUEST.outputs[0], value: 60001}, ...BTC_REQUEST.outputs.slice(1)]};
    expect(() => checkSignedTx(BTC_SIGNED, other, CoinType.BTC, 1000)).toThrow('pays someone');
  });

  test('builds a request from the bc1q coins only', () => {
    const legacySpk = '76a914fc7250a211deddc70ee5a2738de5f07817351cef88ac';
    const {request: r, maxFee} = buildSafeRequest({
      coin: CoinType.BTC,
      fromAddress: BTC_FROM,
      toAddress: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2',
      amountSats: 60000,
      satPerByte: 10,
      utxos: [
        {txid: 'b'.repeat(64), vout: 0, value: 900000, scriptPubKey: legacySpk},
        {txid: 'a'.repeat(64), vout: 1, value: 100000, scriptPubKey: BTC_SPK},
      ],
    });
    expect(r.chain).toBe('BTC');
    expect(r.inputs).toEqual([{birthTxId: 'a'.repeat(64), birthIndex: 1, value: 100000, owner: BTC_FROM}]);
    expect(r.changeTo).toBe(BTC_FROM);
    expect(r.feeRate).toBe(0.0001);
    // 68 + 3 x 34 + 10 = 180 vB estimated, above Safe's 11 + 68 + 34 + 31 = 144.
    expect(maxFee).toBe(1800 + 546);
  });

  test('refuses a classic sender, Taproot and fee rates over 200 sat/vB', () => {
    const base = {
      coin: CoinType.BTC,
      fromAddress: BTC_FROM,
      toAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      amountSats: 60000,
      satPerByte: 10,
      utxos: [{txid: 'a'.repeat(64), vout: 1, value: 100000, scriptPubKey: BTC_SPK}],
    };
    expect(() => buildSafeRequest({...base, fromAddress: '1Q1pE5vPGEEMqRcVRMbtBK842Y6Pzo6nK9'})).toThrow('bc1q');
    expect(() =>
      buildSafeRequest({...base, toAddress: 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'}),
    ).toThrow();
    expect(() => buildSafeRequest({...base, satPerByte: 201})).toThrow('1–200 sat/vB');
    expect(buildSafeRequest({...base, satPerByte: 200}).request.feeRate).toBe(0.002);
  });
});
