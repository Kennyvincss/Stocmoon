import { getAddress, isAddress } from "viem";
import { stockRounds } from "@/lib/server/rounds";
import { ensureIndexed } from "@/lib/server/sync";
import { bad, json, rateLimit } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Parimutuel rounds of one stock: next (taking bets), live and previous round per duration. ?target= picks the round kind (0 = UP/DOWN, bps), ?duration= adds the live round's start price. */
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const limited = await rateLimit("rounds", 300);
  if (limited) return limited;
  const { token } = await ctx.params;
  if (!isAddress(token, { strict: false })) return bad("Invalid token address");
  const sp = new URL(req.url).searchParams;
  const d = Number(sp.get("duration") ?? 0) || undefined;
  const target = Number(sp.get("target") ?? 0);
  if (!Number.isInteger(target) || Math.abs(target) > 5000) return bad("Invalid target");
  void ensureIndexed();
  try {
    const data = await stockRounds(getAddress(token), d, target);
    // feed contract addresses are internal plumbing; the page doesn't need them
    return json(JSON.parse(JSON.stringify(data, (k, v) => (k === "feed" ? undefined : v))));
  } catch (e) {
    console.error("[rounds]", (e as Error).message.slice(0, 300));
    return json({ available: false, reason: "Rounds are temporarily unavailable. Please try again shortly." }, { status: 502 });
  }
}
