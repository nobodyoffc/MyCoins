/**
 * ETH, USDT and USDC with Safe: the request is the unsigned EIP-1559 TX. Safe's signed TX
 * (Safe repo, EthTxTest) is byte-identical to MyCoins' own signer for the same TX.
 */
import {
  buildSafeEthRequest,
  checkSignedEthTx,
  ethSigner,
  isEthAddress,
  isWholeSignedEthTx,
  parseSignedEthTx,
  toChecksumAddress,
} from '../../src/coins/eth/offline-eth';
import {signEthTransaction} from '../../src/coins/eth/tx-builder';
import {encodeTransferData, ERC20_CONTRACTS} from '../../src/coins/erc20/tx-builder';
import {CoinType} from '../../src/coins/types';
import {hexToBytes} from '../../src/crypto/encoding';
import {getPublicKey} from '../../src/crypto/keys';
import {pubKeyToAddress} from '../../src/crypto/address';

const KEY = hexToBytes('11'.repeat(32));
const FROM = pubKeyToAddress(getPublicKey(KEY, true), CoinType.ETH);
const TO = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'; // EIP-55 example
const GWEI = 1_000_000_000n;

const gas = {nonce: 7, maxFeePerGas: 40n * GWEI, maxPriorityFeePerGas: GWEI + GWEI / 2n};

function mySigned(req: {unsignedTx: string}, token: boolean, amount: bigint, nonce: number) {
  return signEthTransaction(
    {
      chainId: 1,
      nonce,
      maxPriorityFeePerGas: gas.maxPriorityFeePerGas,
      maxFeePerGas: gas.maxFeePerGas,
      gasLimit: token ? 65000n : 21000n,
      to: token ? ERC20_CONTRACTS.USDT : TO,
      value: token ? 0n : amount,
      data: token ? encodeTransferData(TO, amount) : new Uint8Array(0),
    },
    KEY,
  ).rawHex.slice(2);
}

test('EIP-55 addresses', () => {
  for (const a of [
    '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
    '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
    '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
    '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb',
  ]) {
    expect(toChecksumAddress(a.toLowerCase())).toBe(a);
    expect(isEthAddress(a)).toBe(true);
  }
  expect(isEthAddress(TO.toLowerCase())).toBe(true);
  expect(isEthAddress(TO.replace('a', 'A'))).toBe(false); // wrong checksum
  expect(isEthAddress('0x1234')).toBe(false);
  // Private key 1's address, a well-known value.
  expect(pubKeyToAddress(getPublicKey(hexToBytes('00'.repeat(31) + '01'), true), CoinType.ETH).toLowerCase()).toBe(
    '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf',
  );
});

test('ETH transfer: request, signer and check', () => {
  const amount = 12_300_000_000_000_000n; // 0.0123 ETH
  const {request, maxFee} = buildSafeEthRequest({coin: CoinType.ETH, fromAddress: FROM, toAddress: TO, amount, ...gas});
  expect(maxFee).toBe(21000n * 40n * GWEI);
  const signed = mySigned(request, false, amount, 7);
  expect(isWholeSignedEthTx(signed)).toBe(true);
  expect(isWholeSignedEthTx(signed.slice(0, -2))).toBe(false);
  expect(ethSigner(signed)).toBe(toChecksumAddress(FROM));
  const {txHash} = checkSignedEthTx(signed, request);
  console.log(`ETH_FROM=${toChecksumAddress(FROM)}`);
  console.log(`ETH_UNSIGNED=${request.unsignedTx}`);
  console.log(`ETH_SIGNED=${signed}`);
  console.log(`ETH_HASH=${txHash}`);
});

test('USDT transfer: request, signer and check', () => {
  const amount = 12_340_000n; // 12.34 USDT
  const {request, maxFee} = buildSafeEthRequest({coin: CoinType.USDT, fromAddress: FROM, toAddress: TO, amount, ...gas, nonce: 8});
  expect(maxFee).toBe(65000n * 40n * GWEI);
  const signed = mySigned(request, true, amount, 8);
  const {txHash} = checkSignedEthTx(signed, request);
  const f = parseSignedEthTx(signed).fields;
  expect((f[5] as Uint8Array).length).toBe(20); // to = the USDT contract
  console.log(`USDT_UNSIGNED=${request.unsignedTx}`);
  console.log(`USDT_SIGNED=${signed}`);
  console.log(`USDT_HASH=${txHash}`);
});

test('a signed TX that differs from the request is refused', () => {
  const amount = 12_300_000_000_000_000n;
  const {request} = buildSafeEthRequest({coin: CoinType.ETH, fromAddress: FROM, toAddress: TO, amount, ...gas});
  // Another nonce: a different TX.
  expect(() => checkSignedEthTx(mySigned(request, false, amount, 8), request)).toThrow(/not the one/);
  // Signed by another key.
  const other = signEthTransaction(
    {chainId: 1, ...gas, gasLimit: 21000n, to: TO, value: amount, data: new Uint8Array(0)},
    hexToBytes('22'.repeat(32)),
  ).rawHex;
  expect(() => checkSignedEthTx(other, request)).toThrow(/sender/);
});

test('requests Safe would refuse are not made', () => {
  const base = {coin: CoinType.ETH, fromAddress: FROM, toAddress: TO, amount: 1n, ...gas};
  expect(() => buildSafeEthRequest({...base, amount: 0n})).toThrow();
  expect(() => buildSafeEthRequest({...base, toAddress: '0x' + '0'.repeat(40)})).toThrow();
  expect(() => buildSafeEthRequest({...base, toAddress: TO.replace('a', 'A')})).toThrow();
  expect(() => buildSafeEthRequest({...base, maxFeePerGas: 3000n * GWEI})).toThrow(/0.05 ETH/);
  expect(() => buildSafeEthRequest({...base, coin: CoinType.BTC})).toThrow();
});
