import { intradayAssetId } from "@stocmoon/core";
import { db } from "@/lib/server/db";
import { getStocks } from "@/lib/server/stocks";
import { ensureIndexed } from "@/lib/server/sync";
import { cached } from "@/lib/server/cache";
import { json, rateLimit } from "@/lib/server/http";
import { publicEnv } from "@/lib/public-env";

export const dynamic = "force-dynamic";

export interface RecentActivity {
  kind: "bet" | "result";
  symbol: string;
  iconUrl: string | null;
  token: string;
  duration: number;
  targetBps: number;
  side: "UP" | "DOWN" | null;
  amount: string | null;
  outcome: string | null;
  account: string | null;
  time: number;
}

/** Latest bets and round results across all players (for the home page). */
export async function GET() {
  const limited = await rateLimit("rounds-recent", 120);
  if (limited) return limited;
  const sql = db();
  if (!sql || !publicEnv.rounds) return json({ items: [] });
  void ensureIndexed();
  const r = await cached("rounds:recent", 10_000, async () => {
    const [bets, results, stocks] = await Promise.all([
      sql<{ account: string; is_up: boolean; amount: string; block_time: Date; asset: string; duration: number; target_bps: number }[]>`
        select b.account, b.is_up, b.amount::text, b.block_time, r.asset, r.duration, r.target_bps
        from round_bets b join rounds r on r.chain_id = b.chain_id and r.round_id = b.round_id
        where b.chain_id = ${publicEnv.chainId} and b.block_time is not null
        order by b.block_time desc limit 8`,
      sql<{ outcome: string; settled_at: Date; asset: string; duration: number; target_bps: number }[]>`
        select outcome, settled_at, asset, duration, target_bps from rounds
        where chain_id = ${publicEnv.chainId} and outcome <> 'NONE' and settled_at is not null
        order by settled_at desc limit 6`,
      getStocks(),
    ]);
    const byPseudo = new Map(stocks.stocks.map((s) => [intradayAssetId(s.address).toLowerCase(), s]));
    const items: RecentActivity[] = [];
    for (const b of bets) {
      const s = byPseudo.get(b.asset);
      if (!s) continue;
      items.push({
        kind: "bet", symbol: s.symbol, iconUrl: s.iconUrl, token: s.address, duration: b.duration, targetBps: b.target_bps ?? 0,
        side: b.is_up ? "UP" : "DOWN", amount: b.amount.split(".")[0]!, outcome: null,
        account: `${b.account.slice(0, 6)}…${b.account.slice(-4)}`, time: Math.floor(b.block_time.getTime() / 1000),
      });
    }
    for (const x of results) {
      const s = byPseudo.get(x.asset);
      if (!s) continue;
      items.push({
        kind: "result", symbol: s.symbol, iconUrl: s.iconUrl, token: s.address, duration: x.duration, targetBps: x.target_bps ?? 0,
        side: null, amount: null, outcome: x.outcome, account: null, time: Math.floor(x.settled_at.getTime() / 1000),
      });
    }
    return items.sort((a, b) => b.time - a.time).slice(0, 8);
  }).catch(() => ({ value: [] as RecentActivity[] }));
  return json({ items: r.value }, { maxAge: 10 });
}
