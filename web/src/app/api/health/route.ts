import { db } from "@/lib/server/db";
import { chainClient } from "@/lib/server/chain";
import { contractsConfigured, publicEnv } from "@/lib/public-env";

export const dynamic = "force-dynamic";

export async function GET() {
  const [block, database] = await Promise.all([
    chainClient().getBlockNumber().then((b) => b.toString()).catch((e: Error) => `error: ${e.message.slice(0, 80)}`),
    db() ? db()!`select 1`.then(() => "ok").catch(() => "error") : Promise.resolve("not configured"),
  ]);
  // counts only (no query text): transactions left open by frozen functions, and how far indexing has got
  const sql = db();
  const diag = sql && database === "ok"
    ? await Promise.race([
        Promise.all([
          sql<{ n: number }[]>`select count(*)::int n from pg_stat_activity where datname = current_database()
            and state like 'idle in transaction%' and state_change < now() - interval '60 seconds'`,
          sql<{ last_block: string }[]>`select last_block from indexer_state where chain_id = ${publicEnv.chainId}`.catch(() => []),
        ]).then(([a, b]) => ({ abandonedTransactions: a[0]?.n ?? 0, indexedBlock: b[0]?.last_block ?? null })),
        new Promise<{ timeout: true }>((res) => setTimeout(() => res({ timeout: true }), 3_000)),
      ]).catch(() => ({}))
    : {};
  return Response.json({ chainId: publicEnv.chainId, contractsConfigured, block, database, ...diag });
}
