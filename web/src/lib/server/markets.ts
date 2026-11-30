import { parseAbiItem, type Address } from "viem";
import {
  CANDIDATE_DURATIONS, findSettlementProof, intradayAssetId, normalizeMarket, marketPhase, stocMoonLensAbi, stocMoonMarketsAbi,
  type MarketData, type MarketPhase, type RawMarket,
} from "@stocmoon/core";
import { publicEnv } from "../public-env";
import { cached, invalidate } from "./cache";
import { chainClient } from "./chain";
import { db } from "./db";
import { marketEvents } from "./logs";
import { getStocks, onchainRegistry, type OnchainAsset } from "./stocks";

export interface AssetMeta {
  address: Address;
  symbol: string;
  name: string;
  iconUrl: string | null;
  decimals: number | null;
  /** True when this is a stock's intraday (5m–4H) settlement feed rather than its Chainlink feed. */
  intraday?: boolean;
}

export interface MarketView extends MarketData {
  phase: MarketPhase;
  duration: number;
  assetMetaA: AssetMeta | null;
  assetMetaB: AssetMeta | null;
  question: string | null;
  rulesURI: string | null;
  /** Latest price of asset A's settlement feed (display). */
  currentPriceA: number | null;
}

export interface ProtocolConfig {
  configured: boolean;
  chainId: number;
  durations: { duration: number; enabled: boolean; tradingCutoff: number }[];
  lpFeeBps: number;
  protocolFeeBps: number;
  settlementDelay: number;
  resolutionWindow: number;
  disputeWindow: number;
  minInitialLiquidity: string;
  openCreation: boolean;
  eligibilityRequired: boolean;
  paused: boolean;
}

/** newest markets read from the chain on every refresh (older open ones come from the database by id) */
const MAX_SCAN = 300;
type LensView = { id: bigint; market: RawMarket; priceYes: bigint; yesSupply: bigint; noSupply: bigint };

/** Markets by id (any age), straight from the chain. */
async function rawByIds(ids: number[]): Promise<MarketData[]> {
  const lens = publicEnv.lens;
  if (!lens || !ids.length) return [];
  const c = chainClient();
  const out: MarketData[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const res = await c.multicall({
      allowFailure: true,
      contracts: ids.slice(i, i + 100).map((id) => ({ address: lens, abi: stocMoonLensAbi, functionName: "getMarketView", args: [BigInt(id)] }) as const),
    });
    for (const r of res) if (r.status === "success") {
      const v = r.result as unknown as LensView;
      if (v.market.closeTime > 0n) out.push(normalizeMarket(v.id, v.market, v));
    }
  }
  return out;
}

/**
 * Ids of markets that matter beyond the newest page: every unsettled market (a 30D market is thousands of markets
 * old by the time it closes) and those settled in the last 6 hours. Needs the database; capped at 3s.
 */
async function relevantIds(): Promise<number[]> {
  const sql = db();
  if (!sql) return [];
  const q = sql<{ market_id: string }[]>`
    select market_id from markets where chain_id = ${publicEnv.chainId}
      and (status <> 'RESOLVED' or resolved_at > now() - interval '6 hours')`.then((rows) => rows.map((r) => Number(r.market_id)));
  return Promise.race([q.catch(() => []), new Promise<number[]>((res) => setTimeout(() => res([]), 3_000))]);
}

export async function protocolConfig(): Promise<ProtocolConfig> {
  const markets = publicEnv.markets;
  const empty: ProtocolConfig = {
    configured: false, chainId: publicEnv.chainId, durations: [], lpFeeBps: 0, protocolFeeBps: 0, settlementDelay: 0,
    resolutionWindow: 0, disputeWindow: 0, minInitialLiquidity: "0", openCreation: false, eligibilityRequired: false, paused: false,
  };
  if (!markets) return empty;
  const r = await cached("config", 60_000, async () => {
    const c = chainClient();
    const read = <T,>(functionName: string, args: unknown[] = []) =>
      c.readContract({ address: markets, abi: stocMoonMarketsAbi, functionName: functionName as never, args: args as never }) as Promise<T>;
    const durations = await Promise.all(
      CANDIDATE_DURATIONS.map(async (d) => {
        const [enabled, tradingCutoff] = await read<readonly [boolean, number]>("durations", [d]);
        return { duration: d, enabled, tradingCutoff: Number(tradingCutoff) };
      }),
    );
    const [lp, proto, delay, window_, dispute, minLiq, open, elig, paused] = await Promise.all([
      read<number>("lpFeeBps"), read<number>("protocolFeeBps"), read<number>("settlementDelay"), read<number>("resolutionWindow"),
      read<number>("disputeWindow"), read<bigint>("minInitialLiquidity"), read<boolean>("openCreation"),
      read<boolean>("eligibilityRequired"), read<boolean>("paused"),
    ]);
    return {
      configured: true, chainId: publicEnv.chainId, durations, lpFeeBps: Number(lp), protocolFeeBps: Number(proto),
      settlementDelay: Number(delay), resolutionWindow: Number(window_), disputeWindow: Number(dispute),
      minInitialLiquidity: minLiq.toString(), openCreation: open, eligibilityRequired: elig, paused,
    } satisfies ProtocolConfig;
  });
  return r.value;
}



async function rawMarkets(): Promise<MarketData[]> {
  const lens = publicEnv.lens;
  if (!lens) return [];
  const r = await cached("markets:raw", 8_000, async () => {
    const c = chainClient();
    const [newest, extra] = await Promise.all([
      (async () => {
        const out: MarketData[] = [];
        for (let offset = 0; offset < MAX_SCAN; offset += 100) {
          const page = (await c.readContract({
            address: lens, abi: stocMoonLensAbi, functionName: "listMarkets", args: [BigInt(offset), 100n],
          })) as readonly LensView[];
          for (const v of page) out.push(normalizeMarket(v.id, v.market, v));
          if (page.length < 100) break;
        }
        return out;
      })(),
      relevantIds(),
    ]);
    const have = new Set(newest.map((m) => m.id));
    const older = await rawByIds(extra.filter((id) => !have.has(id))).catch(() => []);
    return [...newest, ...older].sort((a, b) => b.id - a.id);
  });
  return r.value;
}

const EVENT_DETAILS = parseAbiItem("event EventMarketDetails(uint256 indexed marketId, string question, string rulesURI)");

async function eventDetails(): Promise<Map<number, { question: string; rulesURI: string }>> {
  const out = new Map<number, { question: string; rulesURI: string }>();
  if (!publicEnv.markets) return out;
  const r = await cached("markets:eventDetails", 60_000, async () => {
    const sql = db();
    if (sql) {
      // never let the database hold up the market list: fall back to chain events after 3s
      const rows = await Promise.race([
        sql<{ market_id: string; question: string; rules_uri: string }[]>`
          select market_id, question, rules_uri from earnings_events where chain_id = ${publicEnv.chainId}`.catch(() => []),
        new Promise<never[]>((res) => setTimeout(() => res([]), 3_000)),
      ]);
      if (rows.length) return rows.map((x) => [Number(x.market_id), { question: x.question, rulesURI: x.rules_uri }] as const);
    }
    const logs = await marketEvents(EVENT_DETAILS);
    return logs.map((l) => [Number(l.args.marketId), { question: l.args.question ?? "", rulesURI: l.args.rulesURI ?? "" }] as const);
  }).catch(() => ({ value: [] as (readonly [number, { question: string; rulesURI: string }])[] }));
  for (const [k, v] of r.value) out.set(k, v);
  return out;
}

export async function listMarkets(filter: { kind?: string; asset?: string; phase?: string } = {}): Promise<MarketView[]> {
  return enrich(await rawMarkets(), filter);
}

/** Markets by id (any age), with the same details as listMarkets. */
export async function marketsByIds(ids: number[]): Promise<MarketView[]> {
  return enrich(await rawByIds([...new Set(ids)]), {});
}

async function enrich(markets: MarketData[], filter: { kind?: string; asset?: string; phase?: string }): Promise<MarketView[]> {
  const [stocks, details] = await Promise.all([getStocks(), eventDetails()]);
  const registry: Map<string, OnchainAsset> = await onchainRegistry().catch(() => new Map());
  const meta = new Map<string, AssetMeta>();
  const intradayOf = new Map<string, string>(); // pseudo asset -> token (lowercase)
  for (const s of stocks.stocks) {
    meta.set(s.address.toLowerCase(), {
      address: s.address, symbol: s.symbol, name: s.name, iconUrl: s.iconUrl,
      decimals: registry.get(s.address.toLowerCase())?.decimals ?? null,
    });
    const pseudo = intradayAssetId(s.address).toLowerCase();
    if (registry.has(pseudo)) {
      intradayOf.set(pseudo, s.address.toLowerCase());
      meta.set(pseudo, {
        address: s.address, symbol: s.symbol, name: s.name, iconUrl: s.iconUrl,
        decimals: registry.get(pseudo)?.decimals ?? null, intraday: true,
      });
    }
  }
  const metaFor = (a: Address): AssetMeta | null => {
    if (!a || /^0x0+$/.test(a)) return null;
    const m = meta.get(a.toLowerCase());
    if (m) return m;
    const reg = registry.get(a.toLowerCase());
    return { address: a, symbol: `${a.slice(0, 6)}…`, name: "Unlisted token", iconUrl: null, decimals: reg?.decimals ?? null };
  };
  const now = Math.floor(Date.now() / 1000);
  return markets
    .map((m) => ({
      ...m,
      phase: marketPhase(m, now),
      duration: m.closeTime - m.openTime,
      assetMetaA: metaFor(m.assetA),
      assetMetaB: m.kind === "BATTLE" ? metaFor(m.assetB) : null,
      question: details.get(m.id)?.question ?? null,
      rulesURI: details.get(m.id)?.rulesURI ?? null,
      currentPriceA: registry.get(m.assetA.toLowerCase())?.feedPrice ?? null,
    }))
    .filter((m) => (!filter.kind || m.kind === filter.kind))
    .filter((m) => {
      if (!filter.asset) return true;
      const want = filter.asset.toLowerCase();
      const tokenA = intradayOf.get(m.assetA.toLowerCase()) ?? m.assetA.toLowerCase();
      return tokenA === want || m.assetB.toLowerCase() === want;
    })
    .filter((m) => (!filter.phase || m.phase === filter.phase));
}

export async function getMarket(id: number): Promise<MarketView | null> {
  const all = await listMarkets();
  return all.find((m) => m.id === id) ?? (await marketsByIds([id]))[0] ?? null;
}

export function invalidateMarkets() {
  invalidate("markets:");
}

/**
 * Computes the settlement proof (round ids in effect at closeTime). This is a convenience: the contract
 * verifies the proof independently, so a wrong proof can only make the transaction revert.
 */
export async function settlementProof(m: MarketView) {
  if (m.kind === "EVENT") return null;
  const target = BigInt(m.closeTime);
  const a = await findSettlementProof(chainClient(), m.feedA, target);
  const b = m.kind === "BATTLE" ? await findSettlementProof(chainClient(), m.feedB, target) : null;
  const staleA = Number(target - a.updatedAt) > m.maxStaleness;
  const staleB = b ? Number(target - b.updatedAt) > m.maxStaleness : false;
  return {
    roundA: a.roundId.toString(), nextRoundA: a.nextRoundId.toString(), answerA: a.answer.toString(), updatedAtA: Number(a.updatedAt),
    roundB: b?.roundId.toString() ?? "0", nextRoundB: b?.nextRoundId.toString() ?? "0", answerB: b?.answer.toString() ?? "0",
    updatedAtB: b ? Number(b.updatedAt) : 0,
    stale: staleA || staleB,
  };
}
