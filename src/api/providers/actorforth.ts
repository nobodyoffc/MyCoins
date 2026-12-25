import {CoinAPI, APIConfig} from '../types';
import {CoinType, UTXO, Transaction, FeeEstimate} from '../../coins/types';
import {fetchWithTimeout} from '../http';

/**
 * ActorForth REST API provider: BCH only, free, no API key.
 * Default server: https://rest.bch.actorforth.org (a Bitcoin Cash Node
 * behind the rest.bitcoin.com v2 API).
 *
 * Its replies differ from Blockbook's in three ways this adapter handles:
 *  - `balanceSat` already includes unconfirmed coins (and unconfirmed spends),
 *    so the confirmed balance is `balanceSat - unconfirmedBalanceSat`;
 *  - amounts in transactions are BCH decimals, not satoshis (even the field
 *    named `valueSat` on inputs);
 *  - the address history is one unpaged list, oldest first.
 */
export class ActorForthAPI implements CoinAPI {
  private config: APIConfig;
  private coin: CoinType;

  constructor(coin: CoinType, config?: Partial<APIConfig>) {
    this.coin = coin;
    this.config = {
      baseUrl: config?.baseUrl || 'https://rest.bch.actorforth.org',
      apiKey: config?.apiKey,
      timeout: config?.timeout || 15000,
    };
  }

  private get baseUrl(): string {
    return this.config.baseUrl.replace(/\/$/, '').replace(/\/v2$/, '');
  }

  private async fetchJson(path: string): Promise<any> {
    const resp = await fetchWithTimeout(`${this.baseUrl}/v2${path}`, {}, this.config.timeout);
    let json: any;
    try {
      json = await resp.json();
    } catch {
      json = undefined;
    }
    if (json && typeof json === 'object' && !Array.isArray(json) && json.error) {
      throw new Error(`ActorForth API error: ${json.error}`);
    }
    if (!resp.ok) {
      throw new Error(`ActorForth API error: ${resp.status} ${resp.statusText}`);
    }
    return json;
  }

  /** BCH decimal (number or string) to whole satoshis, without float drift. */
  static toSats(v: unknown): number {
    const n = typeof v === 'string' ? parseFloat(v) : Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 1e8);
  }

  private static normalizeAddr(addr: string): string {
    return addr.toLowerCase().replace(/^.*:/, '');
  }

  async getBalance(address: string): Promise<string> {
    const json = await this.fetchJson(`/address/details/${address}`);
    const total = Number(json?.balanceSat ?? 0);
    const pending = Number(json?.unconfirmedBalanceSat ?? 0);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(pending)) {
      throw new Error('ActorForth returned an invalid balance');
    }
    return String(total - pending);
  }

  async getRawTransaction(txid: string): Promise<string> {
    const raw = await this.fetchJson(`/rawtransactions/getRawTransaction/${txid}`);
    if (typeof raw !== 'string' || !/^[0-9a-f]+$/i.test(raw)) {
      throw new Error('ActorForth returned no raw transaction');
    }
    return raw;
  }

  async getUTXOs(address: string): Promise<UTXO[]> {
    const json = await this.fetchJson(`/address/utxo/${address}`);
    if (!Array.isArray(json?.utxos)) return [];
    // Like Blockbook, unconfirmed outputs are included, so change is
    // spendable right away.
    return json.utxos.map((u: any) => ({
      txid: u.txid,
      vout: u.vout,
      value: Number(u.satoshis),
      scriptPubKey: typeof json.scriptPubKey === 'string' ? json.scriptPubKey : '',
    }));
  }

  async broadcastTransaction(rawHex: string): Promise<string> {
    const txid = await this.fetchJson(`/rawtransactions/sendRawTransaction/${rawHex}`);
    if (typeof txid === 'string' && /^[0-9a-f]{64}$/i.test(txid)) return txid;
    throw new Error(`Broadcast failed: ${JSON.stringify(txid)}`);
  }

  async getTransactionHistory(address: string, page: number = 0): Promise<Transaction[]> {
    // The server returns the whole history at once.
    if (page > 0) return [];
    const json = await this.fetchJson(`/address/transactions/${address}`);
    if (!Array.isArray(json?.txs)) return [];
    // Each entry is either a transaction or [transaction, status].
    const txs = json.txs.map((e: any) => (Array.isArray(e) ? e[0] : e)).filter((t: any) => t && t.txid);
    const target = ActorForthAPI.normalizeAddr(address);
    const own = (a?: string) => typeof a === 'string' && ActorForthAPI.normalizeAddr(a) === target;

    return txs.reverse().map((tx: any) => {
      const sumIn = (tx.vin || []).reduce(
        (acc: number, vin: any) => (own(vin.cashAddress) ? acc + ActorForthAPI.toSats(vin.valueSat) : acc),
        0,
      );
      const sumOut = (tx.vout || []).reduce(
        (acc: number, vout: any) =>
          (vout.scriptPubKey?.addresses || []).some(own) ? acc + ActorForthAPI.toSats(vout.value) : acc,
        0,
      );
      const net = sumOut - sumIn;
      return {
        txid: tx.txid,
        coin: this.coin,
        from: '',
        to: '',
        amount: String(Math.abs(net)),
        fee: String(ActorForthAPI.toSats(tx.fees)),
        timestamp: tx.blocktime ?? tx.time ?? 0,
        confirmations: tx.confirmations ?? 0,
        direction: net >= 0 ? ('in' as const) : ('out' as const),
      };
    });
  }

  async estimateFee(): Promise<FeeEstimate> {
    // No fee estimate endpoint: use the node's relay fee (BCH per kB).
    const info = await this.fetchJson('/control/getInfo');
    const satPerByte = Math.round((Number(info?.relayfee || 0) * 1e8) / 1000);
    const medium = Math.max(1, satPerByte);
    return {low: medium, medium, high: medium * 2};
  }
}
