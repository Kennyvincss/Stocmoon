import type { Abi, Address, Hash, PublicClient } from "viem";
import { normalizeMarket, stocMoonLensAbi, stocMoonMarketsAbi, type MarketData, type RawMarket } from "@stocmoon/core";
import { log } from "./env";
import type { Sql } from "./db";

type View = { id: bigint; market: RawMarket; priceYes: bigint; yesSupply: bigint; noSupply: bigint };

/**
 * Every market the bot may still have to act on, at any age: unsettled markets (to settle them) and resolved ones
 * whose seed liquidity hasn't been withdrawn yet. With thousands of short markets a day, "the newest N markets" would
 * lose a 7D or 30D market long before it closes, so markets are tracked by id: on start from the database (all
 * unresolved markets) plus the newest ones on chain, then every new id as it appears.
 */
export class MarketTracker {
  private known = new Map<number, MarketData>();
  private lastId = 0;
  private refreshedAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(
    private client: PublicClient,
    private lens: Address,
    private markets: Address,
    private chainId: number,
    private sql: Sql | null,
  ) {}

  private async views(ids: number[]): Promise<MarketData[]> {
    const out: MarketData[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const res = await this.client.multicall({
        allowFailure: false,
        contracts: chunk.map((id) => ({ address: this.lens, abi: stocMoonLensAbi, functionName: "getMarketView", args: [BigInt(id)] }) as const),
      });
      for (const v of res as unknown as View[]) out.push(normalizeMarket(v.id, v.market, v));
    }
    return out;
  }

  private async load() {
    const count = Number(await this.client.readContract({ address: this.markets, abi: stocMoonMarketsAbi, functionName: "marketCount" }));
    const ids = new Set<number>();
    if (this.lastId === 0) {
      for (let id = count; id > Math.max(0, count - 500); id--) ids.add(id);
      if (this.sql) {
        try {
          const rows = await this.sql<{ market_id: string }[]>`
            select market_id from markets where chain_id = ${this.chainId} and status <> 'RESOLVED'`;
          for (const r of rows) ids.add(Number(r.market_id));
        } catch (e) {
          log("tracker", "database unavailable; tracking the newest markets only", { error: (e as Error).message.slice(0, 120) });
        }
      }
    } else {
      for (let id = this.lastId + 1; id <= count; id++) ids.add(id);
      for (const m of this.known.values()) if (m.status !== "RESOLVED") ids.add(m.id);
    }
    for (const m of await this.views([...ids].filter((id) => id >= 1 && id <= count))) this.known.set(m.id, m);
    this.lastId = count;
    this.refreshedAt = Date.now();
  }

  /** Re-reads new and unsettled markets (at most once per `maxAgeMs`) and returns all tracked markets, newest first. */
  async refresh(maxAgeMs = 0): Promise<MarketData[]> {
    if (this.lastId === 0 || Date.now() - this.refreshedAt >= maxAgeMs) {
      this.inflight ??= this.load().finally(() => (this.inflight = null));
      await this.inflight;
    }
    return this.list();
  }

  list(): MarketData[] {
    return [...this.known.values()].sort((a, b) => b.id - a.id);
  }

  /** Stop tracking a resolved market (its liquidity has been withdrawn). */
  forget(id: number) {
    this.known.delete(id);
  }

  /** After a transaction changed a market, refresh it on the next call. */
  touch() {
    this.refreshedAt = 0;
  }
}

let shared: MarketTracker | null = null;
/** One tracker per process (the keeper and the operator share it). */
export function sharedTracker(client: PublicClient, lens: Address, markets: Address, chainId: number, sql: Sql | null): MarketTracker {
  shared ??= new MarketTracker(client, lens, markets, chainId, sql);
  return shared;
}

export interface Call {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args: readonly unknown[];
  label?: string;
}

/**
 * Sends many transactions from one wallet without waiting for each to be mined (the account's nonce manager orders
 * them), then waits until all are mined. Calls that would revert are skipped (simulation). Returns per-call success.
 */
export async function sendAll(
  client: PublicClient,
  wallet: { account: { address: Address }; writeContract: (req: never) => Promise<Hash> },
  calls: Call[],
  tag: string,
): Promise<boolean[]> {
  const hashes: (Hash | null)[] = [];
  for (const c of calls) {
    try {
      const { request } = await client.simulateContract({
        address: c.address, abi: c.abi as Abi, functionName: c.functionName, args: c.args as never, account: wallet.account as never,
      });
      hashes.push(await wallet.writeContract(request as never));
    } catch (e) {
      log(tag, `${c.functionName} skipped`, { label: c.label, error: (e as Error).message.split("\n")[0]!.slice(0, 160) });
      hashes.push(null);
    }
  }
  const sent = hashes.filter((h): h is Hash => h !== null);
  if (!sent.length) return hashes.map(() => false);
  // nonces are sequential: once the last one is mined the others are too
  await client.waitForTransactionReceipt({ hash: sent[sent.length - 1]!, timeout: 120_000 }).catch(() => null);
  const ok: boolean[] = [];
  for (let i = 0; i < calls.length; i++) {
    const h = hashes[i];
    if (!h) {
      ok.push(false);
      continue;
    }
    const r = await client.waitForTransactionReceipt({ hash: h, timeout: 60_000 }).catch(() => null);
    ok.push(r?.status === "success");
    if (r?.status !== "success") log(tag, `${calls[i]!.functionName} failed`, { label: calls[i]!.label, tx: h, status: r?.status ?? "timeout" });
  }
  const n = ok.filter(Boolean).length;
  log(tag, "sent", { calls: calls.length, mined: n, summary: summarize(calls) });
  return ok;
}

function summarize(calls: Call[]) {
  const c: Record<string, number> = {};
  for (const x of calls) c[x.functionName] = (c[x.functionName] ?? 0) + 1;
  return c;
}
