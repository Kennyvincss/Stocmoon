import { db } from "@/lib/server/db";
import { chainClient } from "@/lib/server/chain";
import { contractsConfigured } from "@/lib/public-env";

export const dynamic = "force-dynamic";

/** Liveness only: true when the chain and (if configured) the database answer. No internal details. */
export async function GET() {
  const [chainOk, dbOk] = await Promise.all([
    chainClient().getBlockNumber().then(() => true).catch(() => false),
    db() ? db()!`select 1`.then(() => true).catch(() => false) : Promise.resolve(true),
  ]);
  const ok = contractsConfigured && chainOk && dbOk;
  return Response.json({ ok }, { status: ok ? 200 : 503 });
}
