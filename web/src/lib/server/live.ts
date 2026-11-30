import { hyperliquidQuotes } from "@stocmoon/core";
import { cached } from "./cache";
import { serverEnv } from "./env";

/**
 * Live stock prices for the chart and P&L. Hyperliquid's 24/7 stock perps are also what short markets settle on
 * (published onchain by the operator); Alpaca and Pyth are display-only fallbacks. Pyth publishes sub-second equity prices but, since Pyth's Aug-2026 upgrade,
 * Hermes requires an API key (PYTH_API_KEY, server-side only). Without a key the caller falls back to the
 * Chainlink reference price. These prices are NEVER used for settlement.
 */
const HERMES = process.env.PYTH_HERMES_URL || "https://hermes.pyth.network";

export interface LiveQuote {
  provider: "hyperliquid" | "alpaca" | "pyth";
  /** Underlying share price in USD. */
  price: number;
  /** Unix seconds of the publisher update / trade. */
  publishTime: number;
  /** Provider symbol, e.g. "xyz:NVDA", "NVDA (IEX)" or "Equity.US.NVDA/USD". */
  symbol: string;
  session: "regular" | "24/7";
}

export const pythConfigured = () => Boolean(process.env.PYTH_API_KEY);
export const alpacaConfigured = () => Boolean(process.env.ALPACA_API_KEY_ID && process.env.ALPACA_API_SECRET);
/** Short markets settle on Hyperliquid's 24/7 stock perps unless the deployment uses Alpaca (US hours only). */
export const hyperliquidEnabled = () => process.env.NEXT_PUBLIC_INTRADAY_SOURCE !== "alpaca";
export const liveConfigured = () => hyperliquidEnabled() || alpacaConfigured() || pythConfigured();

/** Hyperliquid stock perp mark price (24/7) — the same price the operator publishes for settlement. */
async function hyperliquidQuote(ticker: string): Promise<LiveQuote | null> {
  // one request returns every stock; share it across tickers for a second
  const r = await cached("hyperliquid:all", 1_000, () => hyperliquidQuotes(ALL_TICKERS, { timeoutMs: 5_000 }));
  const q = r.value[ticker];
  return q ? { provider: "hyperliquid", price: q.markPx, publishTime: q.time, symbol: q.coin, session: "24/7" } : null;
}
// tickers listed on Hyperliquid's xyz venue that StocMoon may ask for (unknown ones are simply absent)
const ALL_TICKERS = ["AAPL", "AMZN", "ANT", "CRCL", "GOOGL", "INTC", "META", "MSFT", "MSTR", "NVDA", "SNDK", "SPCX", "TSLA", "COIN", "AMD", "NFLX", "PLTR", "HOOD", "ORCL"];

const ALPACA_DATA = process.env.ALPACA_DATA_URL || "https://data.alpaca.markets";
const ALPACA_FEED = process.env.ALPACA_FEED || "iex"; // free Basic plan = IEX real-time

/**
 * Alpaca latest trade (free Basic plan: real-time IEX trades). Keys are server-side only.
 * GET /v2/stocks/trades/latest?symbols=NVDA&feed=iex  -> { trades: { NVDA: { p, t } } }
 */
async function alpacaQuote(ticker: string): Promise<LiveQuote | null> {
  const r = await cached(`alpaca:${ticker}`, 1_000, async () => {
    const url = `${ALPACA_DATA}/v2/stocks/trades/latest?symbols=${encodeURIComponent(ticker)}&feed=${ALPACA_FEED}`;
    const res = await fetch(url, {
      headers: { "APCA-API-KEY-ID": process.env.ALPACA_API_KEY_ID!, "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET! },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`alpaca HTTP ${res.status}`);
    const body = (await res.json()) as { trades?: Record<string, { p?: number; t?: string }> };
    return body.trades?.[ticker] ?? null;
  });
  const t = r.value;
  if (!t?.p || !(t.p > 0) || !t.t) return null;
  return { provider: "alpaca", price: t.p, publishTime: Math.floor(Date.parse(t.t) / 1000), symbol: `${ticker} (${ALPACA_FEED.toUpperCase()})`, session: "regular" };
}

/** Live quote: Hyperliquid (the settlement source, 24/7), then Alpaca, then Pyth. Null when none answers. */
export async function liveQuote(ticker: string): Promise<LiveQuote | null> {
  if (hyperliquidEnabled()) {
    const q = await hyperliquidQuote(ticker).catch(() => null);
    if (q) return q;
  }
  if (alpacaConfigured()) {
    const q = await alpacaQuote(ticker).catch(() => null);
    if (q) return q;
  }
  return pythQuote(ticker);
}

function headers(): HeadersInit {
  return process.env.PYTH_API_KEY ? { authorization: `Bearer ${process.env.PYTH_API_KEY}` } : {};
}

/** Pyth feed ids for a ticker: regular-hours feed and 24/7 feed (either may be missing). */
async function feedIds(ticker: string): Promise<{ regular?: string; allDay?: string }> {
  const r = await cached(`pyth:ids:${ticker}`, 24 * 3600_000, async () => {
    const url = `${HERMES}/v2/price_feeds?query=${encodeURIComponent(ticker)}&asset_type=equity`;
    const res = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`pyth feeds HTTP ${res.status}`);
    const list = (await res.json()) as { id: string; attributes: { symbol?: string } }[];
    const find = (s: string) => list.find((f) => f.attributes.symbol === s)?.id;
    return { regular: find(`Equity.US.${ticker}/USD`), allDay: find(`Equity.Index.${ticker}/USD`) };
  });
  return r.value;
}

interface ParsedPrice {
  id: string;
  price: { price: string; expo: number; publish_time: number };
}

/** Pyth: the regular-hours feed if it is fresh (< 60s), otherwise the 24/7 feed. */
async function pythQuote(ticker: string): Promise<LiveQuote | null> {
  if (!pythConfigured()) return null;
  const ids = await feedIds(ticker).catch(() => ({}) as { regular?: string; allDay?: string });
  const want = [ids.regular, ids.allDay].filter(Boolean) as string[];
  if (!want.length) return null;
  const r = await cached(`pyth:latest:${want.join(",")}`, 1_000, async () => {
    const qs = want.map((id) => `ids[]=${id}`).join("&");
    const res = await fetch(`${HERMES}/v2/updates/price/latest?${qs}&parsed=true`, { headers: headers(), signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`pyth latest HTTP ${res.status}`);
    return ((await res.json()) as { parsed: ParsedPrice[] }).parsed;
  });
  const now = Math.floor(Date.now() / 1000);
  const pick = (id?: string) => r.value.find((p) => id && p.id.replace(/^0x/, "") === id.replace(/^0x/, ""));
  const reg = pick(ids.regular);
  const all = pick(ids.allDay);
  const use = reg && now - reg.price.publish_time < 60 ? { p: reg, s: "regular" as const } : all ? { p: all, s: "24/7" as const } : reg ? { p: reg, s: "regular" as const } : null;
  if (!use) return null;
  const price = Number(use.p.price.price) * 10 ** use.p.price.expo;
  if (!(price > 0)) return null;
  return {
    provider: "pyth",
    price,
    publishTime: use.p.price.publish_time,
    symbol: use.s === "regular" ? `Equity.US.${ticker}/USD` : `Equity.Index.${ticker}/USD`,
    session: use.s,
  };
}

void serverEnv;
