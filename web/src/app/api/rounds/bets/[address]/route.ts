import { getAddress, isAddress } from "viem";
import { userRoundBets } from "@/lib/server/rounds";
import { ensureIndexed } from "@/lib/server/sync";
import { bad, json, rateLimit } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** A wallet's round bets (indexed), with final payouts and whether they were claimed. */
export async function GET(_: Request, ctx: { params: Promise<{ address: string }> }) {
  const limited = await rateLimit("round-bets", 120);
  if (limited) return limited;
  const { address } = await ctx.params;
  if (!isAddress(address, { strict: false })) return bad("Invalid address");
  await ensureIndexed();
  return json(await userRoundBets(getAddress(address)).catch(() => ({ available: false, bets: [] })));
}
