import { ensureSchema, syncIndex, syncRounds } from "@stocmoon/core";
import { deployment, env, log, optEnv, sleep } from "./lib/env";
import { appClient } from "./lib/clients";
import { db } from "./lib/db";
import { setupRelayer } from "./relayer";
import { setupKeeper } from "./keeper";
import { setupIntraday } from "./operator";

/**
 * StocMoon all-in-one bot (run on an always-on server):  pnpm bot
 *
 * One process, one wallet (OPERATOR_PRIVATE_KEY), strictly sequential — so the three jobs never send transactions
 * at the same time from the same wallet:
 *   - relayer   copies Base mainnet Chainlink rounds into the testnet mirrors (every RELAYER_INTERVAL_MS, 30s)
 *   - keeper    opens/settles 24H/7D markets and recycles their liquidity (every KEEPER_INTERVAL_MS, 60s)
 *   - intraday  publishes Alpaca prices and opens/settles 5m–1H markets during extended hours (its own cadence)
 *   - indexer   (when DATABASE_URL is set) keeps the website's database up to date — leaderboard, history,
 *               profiles. It sends no transactions, so it runs in its own loop alongside the others.
 * Disable a part with BOT_DISABLE=relayer,keeper,intraday,indexer. Settings: services/.env.
 */

/** Indexes contract events into Postgres until `isStopped()`; a long backfill proceeds in bounded steps. */
async function indexLoop(isStopped: () => boolean) {
  const sql = db()!;
  const d = deployment();
  const client = appClient();
  await ensureSchema(sql);
  log("indexer", "running");
  let lastRoundsLog = 0n;
  while (!isStopped()) {
    let caughtUp = true;
    try {
      const r = await syncIndex(sql, client, {
        chainId: d.chainId, markets: d.markets, deployBlock: BigInt(d.deployBlock),
        confirmations: BigInt(env("INDEXER_CONFIRMATIONS", "3")), logsApi: process.env.LOGS_API_URL, maxRpcBlocks: 4_000n,
      });
      caughtUp = r.caughtUp;
      if (r.events || !r.caughtUp) log("indexer", r.caughtUp ? "indexed" : "catching up", { to: r.to, events: r.events });
      if (d.rounds) {
        const rr = await syncRounds(sql, client, {
          chainId: d.chainId, rounds: d.rounds, deployBlock: BigInt(d.roundsDeployBlock ?? d.deployBlock),
          confirmations: BigInt(env("INDEXER_CONFIRMATIONS", "3")), logsApi: process.env.LOGS_API_URL, maxRpcBlocks: 4_000n,
        });
        caughtUp &&= rr.caughtUp;
        // each pass re-reads recent blocks (explorer lag), so only log real progress
        if (rr.events && rr.to > lastRoundsLog) log("indexer", "rounds indexed", { to: rr.to, events: rr.events });
        if (rr.to > lastRoundsLog) lastRoundsLog = rr.to;
      }
    } catch (e) {
      log("indexer", "sync failed", { error: (e as Error).message.slice(0, 200) });
    }
    await sleep(caughtUp ? Number(env("INDEXER_INTERVAL_MS", "10000")) : 500);
  }
}
async function main() {
  const disabled = new Set((optEnv("BOT_DISABLE") ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const jobs: { name: string; every: number; tick: () => Promise<void>; last: number }[] = [];
  const add = async (name: string, every: number, setup: () => Promise<{ tick: () => Promise<void> }>) => {
    if (disabled.has(name)) return log("bot", `${name} disabled`);
    try {
      const { tick } = await setup();
      jobs.push({ name, every, tick, last: 0 });
    } catch (e) {
      // a part that cannot start (e.g. missing Alpaca keys) must not stop the others
      log("bot", `${name} not started`, { error: (e as Error).message.slice(0, 200) });
    }
  };
  await add("relayer", Number(env("RELAYER_INTERVAL_MS", "30000")), setupRelayer);
  await add("keeper", Number(env("KEEPER_INTERVAL_MS", "60000")), setupKeeper);
  await add("intraday", 2_000, setupIntraday);
  let stop = false;
  process.on("SIGINT", () => (stop = true));
  process.on("SIGTERM", () => (stop = true));
  const indexing = !disabled.has("indexer") && db() !== null;
  if (indexing) {
    void indexLoop(() => stop).catch((e) => log("indexer", "stopped", { error: (e as Error).message.slice(0, 200) }));
  }
  if (!jobs.length && !indexing) throw new Error("No jobs could start — check services/.env");
  log("bot", "running", { jobs: [...jobs.map((j) => j.name), ...(indexing ? ["indexer"] : [])] });

  while (!stop) {
    for (const j of jobs) {
      if (stop || Date.now() - j.last < j.every) continue;
      j.last = Date.now();
      try {
        await j.tick();
      } catch (e) {
        log("bot", `${j.name} tick failed`, { error: (e as Error).message.slice(0, 200) });
      }
    }
    await sleep(1_000);
  }
  log("bot", "stopped");
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
