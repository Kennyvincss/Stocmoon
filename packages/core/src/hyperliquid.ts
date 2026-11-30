/**
 * 24/7 stock prices from Hyperliquid's stock perpetual markets (HIP-3 "xyz" venue): real orders around the clock,
 * including nights, weekends and holidays when US exchanges are closed. Prices are per share; multiply by the token's
 * multiplier for a token price. Public API, no key.
 */
export const HYPERLIQUID_INFO_URL = "https://api.hyperliquid.xyz/info";
export const HYPERLIQUID_DEX = "xyz";

export interface HyperliquidQuote {
  /** our symbol, e.g. NVDA */
  symbol: string;
  /** Hyperliquid market, e.g. xyz:NVDA */
  coin: string;
  /** mark price (robust median of book, last trade and oracle) — the price StocMoon settles on */
  markPx: number;
  /** order-book mid; null when the book is empty (market not live) */
  midPx: number | null;
  oraclePx: number | null;
  /** 24h notional volume in USD */
  dayVolumeUsd: number;
  /** unix seconds when fetched */
  time: number;
}

interface Meta { universe: { name: string; isDelisted?: boolean }[] }
interface Ctx { markPx?: string; midPx?: string | null; oraclePx?: string; dayNtlVlm?: string }

const num = (v: string | null | undefined) => (v == null || v === "" ? null : Number(v));

/** Live quotes for `symbols` (our symbols, e.g. ["NVDA","TSLA"]). Missing, delisted or book-less markets are omitted. */
export async function hyperliquidQuotes(
  symbols: string[],
  opts: { url?: string; dex?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<Record<string, HyperliquidQuote>> {
  const dex = opts.dex ?? HYPERLIQUID_DEX;
  const res = await (opts.fetchImpl ?? fetch)(opts.url ?? HYPERLIQUID_INFO_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "metaAndAssetCtxs", dex }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
  });
  if (!res.ok) throw new Error(`Hyperliquid HTTP ${res.status}`);
  const [meta, ctxs] = (await res.json()) as [Meta, Ctx[]];
  const want = new Map(symbols.map((s) => [`${dex}:${s.toUpperCase()}`, s]));
  const out: Record<string, HyperliquidQuote> = {};
  const now = Math.floor(Date.now() / 1000);
  meta.universe.forEach((u, i) => {
    const sym = want.get(u.name) ?? want.get(`${dex}:${u.name}`);
    const c = ctxs[i];
    if (!sym || !c || u.isDelisted) return;
    const markPx = num(c.markPx);
    const midPx = num(c.midPx);
    if (!markPx || markPx <= 0 || midPx == null) return; // no live book: not a usable price
    out[sym] = { symbol: sym, coin: u.name.includes(":") ? u.name : `${dex}:${u.name}`, markPx, midPx, oraclePx: num(c.oraclePx), dayVolumeUsd: num(c.dayNtlVlm) ?? 0, time: now };
  });
  return out;
}
