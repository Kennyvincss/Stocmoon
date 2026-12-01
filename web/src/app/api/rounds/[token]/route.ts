import { getAddress, isAddress } from "viem";
import { stockRounds } from "@/lib/server/rounds";
import { ensureIndexed } from "@/lib/server/sync";
import { bad, json, rateLimit } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Parimutuel rounds of one stock: next (taking bets), live and previous round per duration. ?duration= adds the live round's start price. */
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const limited = await rateLimit("rounds", 300);
  if (limited) return limited;
  const { token } = await ctx.params;
  if (!isAddress(token, { strict: false })) return bad("Invalid token address");
  const d = Number(new URL(req.url).searchParams.get("duration") ?? 0) || undefined;
  void ensureIndexed();
  try {
    return json(await stockRounds(getAddress(token), d));
  } catch (e) {
    return json({ available: false, reason: `Chain read failed: ${(e as Error).message.slice(0, 160)}` }, { status: 502 });
  }
}
