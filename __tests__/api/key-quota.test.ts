jest.mock('../../src/api/http', () => ({fetchWithTimeout: jest.fn()}));

import {fetchKeyQuota, InvalidKeyError, NetworkError} from '../../src/api/key-quota';
import {fetchWithTimeout} from '../../src/api/http';

const fetchMock = fetchWithTimeout as jest.Mock;
const reply = (status: number, json: any) =>
  Promise.resolve({status, json: () => Promise.resolve(json)});

beforeEach(() => fetchMock.mockReset());

describe('BlockCypher token usage', () => {
  test('reads the hourly hits and limit', async () => {
    fetchMock.mockReturnValue(
      reply(200, {
        token: 'abc',
        limits: {'api/hour': 10000, 'api/second': 500},
        hits: {'api/hour': 280},
      }),
    );
    await expect(fetchKeyQuota('blockcypher', ' abc ', 'https://api.blockcypher.com/v1/')).resolves.toEqual({
      used: 280,
      limit: 10000,
      period: 'hour',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.blockcypher.com/v1/tokens/abc');
  });

  test('an unknown token is an invalid key', async () => {
    // Live reply for a made-up token.
    fetchMock.mockReturnValue(reply(404, {error: 'Error getting token: not found.'}));
    await expect(fetchKeyQuota('blockcypher', 'x', 'https://api.blockcypher.com/v1')).rejects.toBeInstanceOf(
      InvalidKeyError,
    );
  });
});

describe('Blockchair key usage', () => {
  test('reads requests today, the daily limit and expiry', async () => {
    fetchMock.mockReturnValue(
      reply(200, {
        data: {
          valid_until: '2027-03-01 00:00:00',
          max_requests_in_parallel: 5,
          max_requests_per_day: 100000,
          requests_today: 1240,
        },
        context: {code: 200},
      }),
    );
    await expect(fetchKeyQuota('blockchair', 'k', 'https://api.blockchair.com')).resolves.toEqual({
      used: 1240,
      limit: 100000,
      period: 'day',
      validUntil: '2027-03-01',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.blockchair.com/premium/stats?key=k');
  });

  test('a rejected key is an invalid key', async () => {
    // Live reply for a made-up key (HTTP status 402 too).
    fetchMock.mockReturnValue(
      reply(402, {data: null, context: {code: 402, error: 'Invalid API token.', request_cost: 0}}),
    );
    await expect(fetchKeyQuota('blockchair', 'x', 'https://api.blockchair.com')).rejects.toBeInstanceOf(
      InvalidKeyError,
    );
  });
});

describe('Etherscan key usage', () => {
  test('reads credits used, the limit and the reset time', async () => {
    fetchMock.mockReturnValue(
      reply(200, {
        status: '1',
        message: 'OK',
        result: {
          creditsUsed: 22,
          creditsAvailable: 1499978,
          creditLimit: 1500000,
          limitInterval: 'daily',
          intervalExpiryTimespan: '08:42:34',
        },
      }),
    );
    await expect(fetchKeyQuota('etherscan', 'k', '')).resolves.toEqual({
      used: 22,
      limit: 1500000,
      period: 'day',
      resetsIn: '08:42:34',
    });
    expect(fetchMock.mock.calls[0][0]).toContain('module=getapilimit&action=getapilimit&apikey=k');
  });

  test('a rejected key is an invalid key', async () => {
    // Live reply for a made-up key.
    fetchMock.mockReturnValue(
      reply(200, {status: '0', message: 'NOTOK', result: 'Invalid API Key (#err2)'}),
    );
    await expect(fetchKeyQuota('etherscan', 'x', '')).rejects.toBeInstanceOf(InvalidKeyError);
  });

  test('other failures are not reported as an invalid key', async () => {
    fetchMock.mockReturnValue(reply(200, {status: '0', message: 'NOTOK', result: 'Max rate limit reached'}));
    const err = await fetchKeyQuota('etherscan', 'k', '').catch(e => e);
    expect(err).not.toBeInstanceOf(InvalidKeyError);
    expect(err.message).toBe('Max rate limit reached');
  });
});

describe('network failures', () => {
  test('no answer names the host, not the key', async () => {
    fetchMock.mockReturnValue(Promise.reject(new TypeError('Network request failed')));
    const err = await fetchKeyQuota('etherscan', 'SECRETKEY123', '').catch(e => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.host).toBe('api.etherscan.io');
    expect(err.message).not.toContain('SECRETKEY123');
  });

  test('a custom BlockCypher URL names its own host', async () => {
    fetchMock.mockReturnValue(Promise.reject(new Error('Request timed out after 10000ms')));
    const err = await fetchKeyQuota('blockcypher', 'k', 'https://my-proxy.example:8443/v1').catch(e => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.host).toBe('my-proxy.example:8443');
  });
});
