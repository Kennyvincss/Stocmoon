import { isAddress } from "viem";
import { getStock } from "@/lib/server/stocks";
import { liveQuote } from "@/lib/server/live";
import { bad, json, rateLimit } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * Live price (per token) for the chart and P&L. Hyperliquid (24/7) is also the settlement source of rounds and short markets.
 * Token price = underlying live share price (Alpaca IEX or Pyth) × the token's current multiplier (Tokenized Stocks API).
 * Falls back to the Chainlink reference price when no live source is configured or the source fails.
 */
export async function GET(_: Request, ctx: { params: Promise<{ address: string }> }) {
  const limited = await rateLimit("live", 240);
  if (limited) return limited;
  const { address } = await ctx.params;
  if (!isAddress(address, { strict: false })) return bad("Invalid token address");
  const { stock } = await getStock(address);
  if (!stock) return bad("Unknown token", 404);
  const ticker = stock.symbol.replace(/c$/, "").toUpperCase();
  const reference = {
    price: stock.onchain.feedPrice ?? stock.navPrice,
    time: stock.onchain.feedUpdatedAt ?? (stock.navUpdatedAt ? Math.floor(Date.parse(stock.navUpdatedAt) / 1000) : null),
  };
  const q = await liveQuote(ticker).catch(() => null);
  // price and time only — the source and its details stay server-side
  if (q) return json({ price: q.price * (stock.multiplier ?? 1), time: q.publishTime });
  return json({ price: reference.price, time: reference.time });
}
