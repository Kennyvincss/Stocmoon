import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { erc20Abi, maxUint256, type Address } from "viem";
import {
  canScheduleIntradayIn, findSettlementProof, formatEt, hyperliquidQuotes, intradayAssetId, isIntradayOpen, mirrorAggregatorAbi,
  nextIntradayOpen, normalizeRound, oracleAdapterAbi, ROUNDS_LEGACY_ADDRESSES, type IntradayHours, type MarketData, type RawRound, type RoundData,
  stocMoonMarketsAbi, stocMoonRoundsAbi,
} from "@stocmoon/core";
import { fetchAllTokenizedStocks } from "@stocmoon/core";
import { ROOT, deployment, env, isMain, log, operatorKey, optEnv, sleep } from "./lib/env";
import { appClient, walletFor } from "./lib/clients";
import { db } from "./lib/db";
import { sendAll, sharedTracker, type Call } from "./lib/tracker";

/**
 * StocMoon intraday operator — runs on any computer with Node.js (Windows, macOS, Linux):
 *
 *   pnpm operator
 *
 * Settings come from services/.env (see services/server.env.example). It:
 *   1. publishes each stock's price × the token multiplier into its intraday feed (on change + heartbeat)
 *   2. keeps an UP/DOWN market open for every stock and every duration (5m … 30D), plus configured battles
 *   3. settles expired markets with round proofs (the contract verifies them)
 *   4. withdraws its seed liquidity from resolved markets so the USDC is reused
 * Price source (INTRADAY_SOURCE):
 *   - "hyperliquid" (default): Hyperliquid's stock perpetual markets, which trade 24/7 — markets run day and night,
 *     weekends and holidays included
 *   - "alpaca": Alpaca IEX last trades, US extended hours only (INTRADAY_HOURS=extended|regular)
 * Safe to stop and restart at any time.
 *
 * TESTNET trust assumption: the operator is the source of intraday prices (like the testnet Chainlink mirror).
 */

interface IntradayEntry {
  token: Address;
  intradayAsset: Address;
  feed: Address;
}

const ALPACA_DATA = process.env.ALPACA_DATA_URL || "https://data.alpaca.markets";
/** Where intraday prices come from: "hyperliquid" (24/7, default) or "alpaca" (US extended hours). */
export const intradaySource = (): "hyperliquid" | "alpaca" => (process.env.INTRADAY_SOURCE === "alpaca" ? "alpaca" : "hyperliquid");
const ALWAYS = intradaySource() === "hyperliquid";
/** LOCAL TESTING ONLY: treat every moment as regular trading hours. */
const IGNORE_HOURS = process.env.INTRADAY_IGNORE_MARKET_HOURS === "true";
/** "extended" (default): 04:00–20:00 ET; "regular": 09:30–16:00 ET. Only used with the Alpaca source. */
const HOURS: IntradayHours = process.env.INTRADAY_HOURS === "regular" ? "regular" : "extended";
const inSession = (ms: number) => ALWAYS || IGNORE_HOURS || isIntradayOpen(ms, HOURS);
const canSchedule = (now: number, close: number) => ALWAYS || IGNORE_HOURS || canScheduleIntradayIn(HOURS, now, close);
const ALL_DURATIONS = "300,900,1800,3600,14400,86400,604800,2592000";
/** "scheduled" (default, gas saver) or "continuous" price publishing — see duePrices() */
const PUSH_MODE: "scheduled" | "continuous" = process.env.INTRADAY_PUSH_MODE === "continuous" ? "continuous" : "scheduled";
/** publish a round's start/end price at most this many seconds before the boundary */
const PRE_PUSH_S = 8;

/** Latest per-share price and its time for each symbol from the configured source. */
async function latestPrices(symbols: string[]): Promise<Record<string, { p: number; t: number }>> {
  if (!ALWAYS) return alpacaLatest(symbols);
  const q = await hyperliquidQuotes(symbols, { url: optEnv("HYPERLIQUID_INFO_URL"), dex: optEnv("HYPERLIQUID_DEX") });
  return Object.fromEntries(Object.entries(q).map(([s, x]) => [s, { p: x.markPx, t: x.time }]));
}

async function alpacaLatest(symbols: string[]): Promise<Record<string, { p: number; t: number }>> {
  const url = `${ALPACA_DATA}/v2/stocks/trades/latest?symbols=${symbols.join(",")}&feed=${process.env.ALPACA_FEED || "iex"}`;
  const res = await fetch(url, {
    headers: { "APCA-API-KEY-ID": env("ALPACA_API_KEY_ID"), "APCA-API-SECRET-KEY": env("ALPACA_API_SECRET") },
    signal: AbortSignal.timeout(8_000),
  });
  if (res.status === 401 || res.status === 403) throw new Error(`Alpaca rejected the API keys (HTTP ${res.status})`);
  if (!res.ok) throw new Error(`Alpaca HTTP ${res.status}`);
  const body = (await res.json()) as { trades?: Record<string, { p?: number; t?: string }> };
  const out: Record<string, { p: number; t: number }> = {};
  for (const [sym, tr] of Object.entries(body.trades ?? {})) {
    if (tr.p && tr.p > 0 && tr.t) out[sym] = { p: tr.p, t: Math.floor(Date.parse(tr.t) / 1000) };
  }
  return out;
}

/** Sets up the intraday operator and returns one tick (publish prices when due, keeper work when due). */
export async function setupIntraday() {
  const d = deployment();
  const client0 = appClient();
  // Discover intraday feeds from the chain: for every verified stock, check whether its intraday pseudo asset is
  // registered in the OracleAdapter. Adding stocks therefore only needs the admin's DeployIntraday run.
  const { assets } = JSON.parse(readFileSync(join(ROOT, "contracts/config/assets.json"), "utf8")) as { assets: { symbol: string; token: Address }[] };
  const only = optEnv("INTRADAY_SYMBOLS")?.split(",").map((x) => x.trim().toUpperCase());
  const cfg: Record<string, IntradayEntry> = {};
  for (const a of assets) {
    if (only && !only.includes(a.symbol.toUpperCase())) continue;
    const pseudoId = intradayAssetId(a.token);
    const info = await client0.readContract({ address: d.oracleAdapter, abi: oracleAdapterAbi, functionName: "getAsset", args: [pseudoId] });
    if (info.feed && !/^0x0{40}$/i.test(info.feed) && info.enabled) cfg[a.symbol] = { token: a.token, intradayAsset: pseudoId, feed: info.feed };
  }
  const symbols = Object.keys(cfg);
  if (!symbols.length) throw new Error("No intraday feeds registered onchain — run script/DeployIntraday.s.sol first");
  const durations = (optEnv("INTRADAY_DURATIONS") ?? (ALWAYS ? ALL_DURATIONS : "300,900,3600")).split(",").map(Number).sort((a, b) => a - b);
  // seed per market; raised to the contract's minimum when that is higher
  const liquidityWanted = BigInt(env("INTRADAY_LIQUIDITY", ALWAYS ? "1000000" : "5000000"));
  let liquidity = liquidityWanted;
  // battles on the 24/7 feeds: "NVDA:TSLA:86400,..." (symbol:symbol:seconds)
  const battles = (optEnv("INTRADAY_BATTLES") ?? (ALWAYS ? "NVDA:TSLA:3600,NVDA:TSLA:86400,NVDA:TSLA:604800" : ""))
    .split(",").filter(Boolean).map((x) => {
      const [a, b, dur] = x.split(":");
      return { a: a!.toUpperCase(), b: b!.toUpperCase(), dur: Number(dur) };
    });
  const pushEvery = Number(env("INTRADAY_PUSH_INTERVAL_MS", "30000"));
  const heartbeat = Number(env("INTRADAY_HEARTBEAT_S", "240")); // must stay below the feeds' 300s staleness limit
  // a stock only gets NEW markets if it actually traded recently (extended hours can be thin or dead)
  const activityS = Number(env("INTRADAY_ACTIVITY_S", "900"));
  const lastTrade: Record<string, number> = {};
  const keeperEvery = Number(env("INTRADAY_KEEPER_INTERVAL_MS", "20000"));
  const key = operatorKey("KEEPER_PRIVATE_KEY");
  if (!ALWAYS) {
    env("ALPACA_API_KEY_ID");
    env("ALPACA_API_SECRET");
  }

  const client = appClient();
  const wallet = walletFor(key);
  const me = wallet.account.address;
  const pseudo = new Map(symbols.map((s) => [cfg[s]!.intradayAsset.toLowerCase(), s]));
  const tracker = sharedTracker(client, d.lens, d.markets, d.chainId, db());
  log("operator", "started", {
    operator: me, source: intradaySource(), rounds: d.rounds ?? null, ammMarkets: !d.rounds || process.env.INTRADAY_AMM === "true", symbols, durations, battles: battles.map((b) => `${b.a}:${b.b}:${b.dur}`),
    hours: ALWAYS ? "24/7" : HOURS, liquidityUsdc: Number(liquidity) / 1e6,
  });

  const send = async (functionName: string, args: readonly unknown[], address: Address = d.markets, abi: readonly unknown[] = stocMoonMarketsAbi) => {
    const { request } = await client.simulateContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, account: wallet.account });
    const hash = await wallet.writeContract(request as never);
    const r = await client.waitForTransactionReceipt({ hash });
    log("operator", functionName, { args, tx: hash, status: r.status });
    return r.status === "success";
  };

  const allowance = await client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "allowance", args: [me, d.markets] });
  if (allowance < liquidity * 100n) {
    const hash = await wallet.writeContract({ address: d.usdc, abi: erc20Abi, functionName: "approve", args: [d.markets, maxUint256], chain: wallet.chain, account: wallet.account });
    await client.waitForTransactionReceipt({ hash });
    log("operator", "approved USDC", { tx: hash });
  }

  // last published timestamp per symbol, from chain
  const lastTs: Record<string, number> = {};
  const lastAnswer: Record<string, bigint> = {};
  for (const s of symbols) {
    const round = await client.readContract({ address: cfg[s]!.feed, abi: mirrorAggregatorAbi, functionName: "latestRound" });
    lastTs[s] = round > 0n ? Number((await client.readContract({ address: cfg[s]!.feed, abi: mirrorAggregatorAbi, functionName: "latestRoundData" }))[3]) : 0;
  }

  // Token price = share price × the token's multiplier (e.g. SNDK token = 8 shares), matching the Chainlink reference
  // price and the rest of the site. Multipliers come from the Tokenized Stocks API, refreshed hourly.
  const multipliers: Record<string, number> = {};
  let multipliersAt = 0;
  async function refreshMultipliers() {
    if (Date.now() - multipliersAt < 3600_000 && Object.keys(multipliers).length) return;
    try {
      const { stocks } = await fetchAllTokenizedStocks({ baseUrl: optEnv("TOKENIZED_STOCKS_API_URL") });
      for (const s of symbols) {
        const st = stocks.find((x) => x.address.toLowerCase() === cfg[s]!.token.toLowerCase());
        if (st?.multiplier && st.multiplier > 0) multipliers[s] = st.multiplier;
      }
      multipliersAt = Date.now();
    } catch (e) {
      log("operator", "multiplier refresh failed; keeping last known values", { error: (e as Error).message.slice(0, 120) });
    }
  }

  let warnedMissing = "";
  /**
   * Gas saver (default, INTRADAY_PUSH_MODE=scheduled): a stock's price is published only when it is needed —
   *  - heartbeat: every INTRADAY_HEARTBEAT_S (240s), keeping the feed inside its 300s freshness limit so bets are accepted
   *    (all stocks together, so one price fetch serves them all)
   *  - just before the start and the end of every round that has bets (the prices the round settles on), and just after
   *    its end (the next round the settlement proof needs)
   * INTRADAY_PUSH_MODE=continuous publishes on every price change instead (every INTRADAY_PUSH_INTERVAL_MS).
   */
  function duePrices(blockTs: number): Set<string> {
    const due = new Set<string>();
    if (symbols.some((x) => blockTs - lastTs[x]! >= heartbeat)) {
      for (const x of symbols) if (blockTs - lastTs[x]! >= heartbeat - 60) due.add(x);
    }
    for (const pending of pendingBy.values()) {
      for (const rd of pending.values()) {
        const sym = pseudo.get(rd.asset.toLowerCase());
        if (!sym || rd.outcome !== "NONE") continue;
        for (const T of [rd.lockTime, rd.closeTime]) {
          if (blockTs >= T - PRE_PUSH_S && blockTs < T && lastTs[sym]! < T - PRE_PUSH_S) due.add(sym);
        }
        if (blockTs > rd.closeTime && lastTs[sym]! <= rd.closeTime) due.add(sym);
      }
    }
    return due;
  }

  async function publishPrices(blockTs: number) {
    const due = PUSH_MODE === "scheduled" ? duePrices(blockTs) : new Set(symbols);
    if (!due.size) return;
    await refreshMultipliers();
    const trades = await latestPrices(symbols);
    for (const [sym, tr] of Object.entries(trades)) lastTrade[sym] = tr.t;
    const missing = symbols.filter((s) => !trades[s]);
    if (missing.join() !== warnedMissing) {
      if (missing.length) log("operator", `no live ${intradaySource()} price for these symbols — no new markets for them until there is`, { missing });
      warnedMissing = missing.join();
    }
    const calls: Call[] = [];
    const pending: { s: string; updatedAt: number; answer: bigint }[] = [];
    for (const s of symbols) {
      const tr = trades[s];
      if (!tr) continue;
      const mult = multipliers[s];
      if (!mult) continue; // never publish a share price where a token price is expected
      const answer = BigInt(Math.round(tr.p * mult * 1e8));
      if (PUSH_MODE === "scheduled") {
        if (!due.has(s) || blockTs <= lastTs[s]!) continue;
        // the price was fetched just now; chain time is what the round boundaries and proofs use
        calls.push({ address: cfg[s]!.feed, abi: mirrorAggregatorAbi, functionName: "pushRound", args: [BigInt(blockTs), answer, BigInt(blockTs), BigInt(blockTs)], label: s });
        pending.push({ s, updatedAt: blockTs, answer });
        continue;
      }
      let updatedAt: number;
      const stale = blockTs - lastTs[s]! >= heartbeat;
      // publish on a price change, or on the heartbeat (keeps the feed fresh); saves gas across many stocks
      if (tr.t > lastTs[s]! && (answer !== lastAnswer[s] || stale)) updatedAt = Math.min(tr.t, blockTs);
      else if (stale) updatedAt = blockTs; // still the price in effect now
      else continue;
      if (updatedAt <= lastTs[s]!) continue;
      calls.push({ address: cfg[s]!.feed, abi: mirrorAggregatorAbi, functionName: "pushRound", args: [BigInt(updatedAt), answer, BigInt(updatedAt), BigInt(updatedAt)], label: s });
      pending.push({ s, updatedAt, answer });
    }
    if (!calls.length) return;
    const ok = await sendAll(client, wallet as never, calls, "operator");
    ok.forEach((good, i) => {
      if (!good) return;
      lastTs[pending[i]!.s] = pending[i]!.updatedAt;
      lastAnswer[pending[i]!.s] = pending[i]!.answer;
    });
  }

  const isOurs = (m: MarketData) =>
    pseudo.has(m.assetA.toLowerCase()) && (m.kind !== "BATTLE" || pseudo.has(m.assetB.toLowerCase()));

  async function keeperTick(blockTs: number) {
    const markets = (await tracker.refresh()).filter(isOurs);

    // 1. settle expired markets (round proofs; the contract verifies them)
    const settle: Call[] = [];
    for (const m of markets.filter((x) => x.status === "OPEN" && blockTs >= x.closeTime + x.settlementDelay)) {
      if (blockTs > m.closeTime + m.resolutionWindow) {
        settle.push({ address: d.markets, abi: stocMoonMarketsAbi, functionName: "resolveInvalid", args: [BigInt(m.id)], label: `#${m.id}` });
        continue;
      }
      try {
        const a = await findSettlementProof(client, m.feedA, BigInt(m.closeTime));
        const b = m.kind === "BATTLE" ? await findSettlementProof(client, m.feedB, BigInt(m.closeTime)) : null;
        if (m.closeTime - Number(a.updatedAt) > m.maxStaleness || (b && m.closeTime - Number(b.updatedAt) > m.maxStaleness)) {
          log("operator", "no fresh price at close; market will become INVALID after the window", { id: m.id });
          continue;
        }
        settle.push({
          address: d.markets, abi: stocMoonMarketsAbi, functionName: "resolve",
          args: [BigInt(m.id), a.roundId, a.nextRoundId, b?.roundId ?? 0n, b?.nextRoundId ?? 0n], label: `#${m.id}`,
        });
      } catch (e) {
        // usually: no round after the close yet (next price push comes within seconds)
        if (blockTs > m.closeTime + 600) log("operator", "settlement proof not ready", { id: m.id, error: (e as Error).message.slice(0, 120) });
      }
    }
    if (settle.length) {
      await sendAll(client, wallet as never, settle, "operator");
      tracker.touch();
    }

    // 2. withdraw seed liquidity from resolved markets
    const resolved = (await tracker.refresh()).filter((m) => isOurs(m) && m.status === "RESOLVED");
    if (resolved.length) {
      const lps = (await client.multicall({
        allowFailure: false,
        contracts: resolved.map((m) => ({ address: d.markets, abi: stocMoonMarketsAbi, functionName: "lpShares", args: [BigInt(m.id), me] }) as const),
      })) as bigint[];
      const recycle: Call[] = [];
      const ids: number[] = [];
      resolved.forEach((m, i) => {
        if ((lps[i] ?? 0n) > 0n) {
          recycle.push({ address: d.markets, abi: stocMoonMarketsAbi, functionName: "removeLiquidity", args: [BigInt(m.id), lps[i]!, 0n], label: `#${m.id}` });
          ids.push(m.id);
        } else tracker.forget(m.id);
      });
      if (recycle.length) {
        const ok = await sendAll(client, wallet as never, recycle, "operator");
        ok.forEach((good, i) => good && tracker.forget(ids[i]!));
      }
    }

    // 3. keep a market open for every stock × duration (and every battle) — AMM mode only; with the parimutuel
    //    rounds contract configured nobody needs to open markets (INTRADAY_AMM=true keeps opening them anyway)
    if (d.rounds && process.env.INTRADAY_AMM !== "true") return;
    const minLiq = (await client.readContract({ address: d.markets, abi: stocMoonMarketsAbi, functionName: "minInitialLiquidity" })) as bigint;
    liquidity = liquidityWanted > minLiq ? liquidityWanted : minLiq;
    let budget = (await client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [me] })) as bigint;
    const live = (await tracker.refresh()).filter((m) => isOurs(m) && m.status === "OPEN" && blockTs < m.tradingEndsAt);
    const enabled = new Map<number, boolean>();
    for (const dur of new Set([...durations, ...battles.map((b) => b.dur)])) {
      const [on] = await client.readContract({ address: d.markets, abi: stocMoonMarketsAbi, functionName: "durations", args: [dur] });
      enabled.set(dur, on);
    }
    const tradable = new Map<string, boolean>();
    const fresh = async (s: string) => {
      if (!tradable.has(s)) {
        const recent = lastTrade[s] !== undefined && (IGNORE_HOURS || blockTs - lastTrade[s]! <= activityS);
        tradable.set(s, recent && (await client.readContract({ address: d.oracleAdapter, abi: oracleAdapterAbi, functionName: "isTradable", args: [cfg[s]!.intradayAsset] })));
      }
      return tradable.get(s)!;
    };
    const create: Call[] = [];
    let short = false;
    for (const dur of durations) {
      if (!enabled.get(dur) || !canSchedule(blockTs * 1000, (blockTs + dur) * 1000)) continue;
      for (const s of symbols) {
        const asset = cfg[s]!.intradayAsset.toLowerCase();
        if (live.some((m) => m.kind === "UP_DOWN" && m.assetA.toLowerCase() === asset && m.closeTime - m.openTime === dur)) continue;
        if (!(await fresh(s))) continue;
        if (budget < liquidity) {
          short = true;
          break;
        }
        create.push({ address: d.markets, abi: stocMoonMarketsAbi, functionName: "createUpDownMarket", args: [cfg[s]!.intradayAsset, dur, liquidity], label: `${s} ${dur}s` });
        budget -= liquidity;
      }
    }
    for (const b of battles) {
      if (!cfg[b.a] || !cfg[b.b] || !enabled.get(b.dur) || !canSchedule(blockTs * 1000, (blockTs + b.dur) * 1000)) continue;
      const A = cfg[b.a]!.intradayAsset.toLowerCase(), B = cfg[b.b]!.intradayAsset.toLowerCase();
      if (live.some((m) => m.kind === "BATTLE" && m.assetA.toLowerCase() === A && m.assetB.toLowerCase() === B && m.closeTime - m.openTime === b.dur)) continue;
      if (!(await fresh(b.a)) || !(await fresh(b.b))) continue;
      if (budget < liquidity) {
        short = true;
        break;
      }
      create.push({ address: d.markets, abi: stocMoonMarketsAbi, functionName: "createBattleMarket", args: [cfg[b.a]!.intradayAsset, cfg[b.b]!.intradayAsset, b.dur, liquidity], label: `${b.a} vs ${b.b} ${b.dur}s` });
      budget -= liquidity;
    }
    if (short && Date.now() - warnedShortAt > 600_000) {
      log("operator", "not enough USDC to open every market — add test USDC to the operator wallet", { balanceUsdc: Number(budget) / 1e6, perMarketUsdc: Number(liquidity) / 1e6 });
      warnedShortAt = Date.now();
    }
    if (create.length) {
      await sendAll(client, wallet as never, create, "operator");
      tracker.touch();
    }
  }
  let warnedShortAt = 0;

  // ---------------------------------------------------------------- parimutuel rounds
  // Every round that received a bet is listed onchain in order (`getRounds`); the bot follows that list with a
  // cursor and settles each round once it has closed (or voids it after the resolution window).
  // the current rounds contract plus older ones that may still hold unsettled rounds (settle-only)
  const roundsContracts = [...new Set([d.rounds, ...(ROUNDS_LEGACY_ADDRESSES[d.chainId] ?? [])].filter((a): a is Address => Boolean(a)))];
  const cursors = new Map<string, number>();
  const pendingBy = new Map<string, Map<string, RoundData>>();
  async function roundsTick(blockTs: number) {
    for (const addr of roundsContracts) {
      await settleRounds(addr, blockTs).catch((e) => log("operator", "rounds tick failed", { contract: addr, error: (e as Error).message.slice(0, 160) }));
    }
  }
  /** Picks up rounds that received their first bet (cheap: one read when nothing changed). */
  async function discoverRounds(rounds: Address) {
    let roundsCursor = cursors.get(rounds) ?? 0;
    const pendingRounds = pendingBy.get(rounds) ?? new Map<string, RoundData>();
    pendingBy.set(rounds, pendingRounds);
    const count = Number(await client.readContract({ address: rounds, abi: stocMoonRoundsAbi, functionName: "roundsCount" }));
    while (roundsCursor < count) {
      const [ids, rs] = (await client.readContract({
        address: rounds, abi: stocMoonRoundsAbi, functionName: "getRounds", args: [BigInt(roundsCursor), 200n],
      })) as unknown as [bigint[], RawRound[]];
      ids.forEach((id, i) => {
        const r = normalizeRound(id, rs[i]!);
        if (r.outcome === "NONE") pendingRounds.set(r.id, r);
      });
      roundsCursor += ids.length;
      cursors.set(rounds, roundsCursor);
      if (!ids.length) break;
    }
    return pendingRounds;
  }

  async function settleRounds(rounds: Address, blockTs: number) {
    const pendingRounds = await discoverRounds(rounds);
    const due = [...pendingRounds.values()].filter((r) => blockTs > r.closeTime);
    if (!due.length) return;
    // refresh pools (bets may have arrived after we first saw the round)
    const fresh = (await client.multicall({
      allowFailure: false,
      contracts: due.map((r) => ({ address: rounds, abi: stocMoonRoundsAbi, functionName: "getRound", args: [BigInt(r.id)] }) as const),
    })) as unknown as RawRound[];
    const window = Number(await client.readContract({ address: rounds, abi: stocMoonRoundsAbi, functionName: "resolutionWindow" }));
    const calls: Call[] = [];
    due.forEach((old, i) => {
      const r = normalizeRound(BigInt(old.id), fresh[i]!);
      if (r.outcome !== "NONE") pendingRounds.delete(r.id);
      else pendingRounds.set(r.id, r);
    });
    for (const r of due.map((x) => pendingRounds.get(x.id)).filter((x): x is RoundData => Boolean(x))) {
      const label = `${r.duration}s@${r.lockTime}`;
      if (r.upPool === "0" || r.downPool === "0") {
        calls.push({ address: rounds, abi: stocMoonRoundsAbi, functionName: "settle", args: [BigInt(r.id), 0n, 0n, 0n, 0n], label: `${label} one-sided` });
        continue;
      }
      try {
        const a = await findSettlementProof(client, r.feed, BigInt(r.lockTime));
        const b = await findSettlementProof(client, r.feed, BigInt(r.closeTime));
        if (r.lockTime - Number(a.updatedAt) > r.maxStaleness || r.closeTime - Number(b.updatedAt) > r.maxStaleness) throw new Error("stale price");
        calls.push({ address: rounds, abi: stocMoonRoundsAbi, functionName: "settle", args: [BigInt(r.id), a.roundId, a.nextRoundId, b.roundId, b.nextRoundId], label });
      } catch (e) {
        if (blockTs > r.closeTime + window) {
          calls.push({ address: rounds, abi: stocMoonRoundsAbi, functionName: "invalidate", args: [BigInt(r.id)], label });
        } else if (blockTs > r.closeTime + 600) {
          log("operator", "round not settleable yet", { round: label, error: (e as Error).message.slice(0, 120) });
        }
      }
    }
    if (!calls.length) return;
    const ok = await sendAll(client, wallet as never, calls, "operator");
    ok.forEach((good, i) => good && pendingRounds.delete(String(calls[i]!.args[0])));
  }

  let lastPush = 0;
  let lastKeep = 0;
  let announcedClosed = false;
  const tick = async () => {
    const blockTs = Number((await client.getBlock()).timestamp);
    const open = inSession(Date.now());
    if (!open && !announcedClosed) {
      const next = nextIntradayOpen(Date.now(), HOURS);
      log("operator", `US market closed: settling and recycling only (prices resume ${next ? formatEt(next) : "next trading day"})`, { hours: HOURS });
    }
    announcedClosed = !open;
    if (open && PUSH_MODE === "scheduled") {
      // new bets must be seen before their round starts, so the start price is published on time
      if (d.rounds) await discoverRounds(d.rounds).catch(() => undefined);
      await publishPrices(blockTs);
    } else if (open && Date.now() - lastPush >= pushEvery) {
      lastPush = Date.now();
      await publishPrices(blockTs);
    }
    // settlement batches can take several seconds: never start one right before a round boundary that needs a price
    const boundarySoon = PUSH_MODE === "scheduled" && [...pendingBy.values()].some((m) =>
      [...m.values()].some((rd) => rd.outcome === "NONE" && [rd.lockTime, rd.closeTime].some((T) => T > blockTs && T - blockTs <= 25)));
    if (!boundarySoon && Date.now() - lastKeep >= keeperEvery) {
      lastKeep = Date.now();
      const now = Number((await client.getBlock()).timestamp);
      await keeperTick(now);
      await roundsTick(now);
    }
  };
  return { tick };
}

async function main() {
  const op = await setupIntraday();
  let stop = false;
  // optional maximum runtime (e.g. CI jobs with a time limit)
  const maxRuntimeMin = Number(optEnv("OPERATOR_MAX_RUNTIME_MIN") ?? "0");
  const startedAt = Date.now();
  process.on("SIGINT", () => (stop = true));
  process.on("SIGTERM", () => (stop = true));
  while (!stop) {
    if (maxRuntimeMin > 0 && Date.now() - startedAt > maxRuntimeMin * 60_000) {
      log("operator", "max runtime reached; exiting", { maxRuntimeMin });
      break;
    }
    try {
      await op.tick();
    } catch (e) {
      log("operator", "tick failed", { error: (e as Error).message.slice(0, 200) });
    }
    await sleep(2_000);
  }
  log("operator", "stopped");
  process.exit(0);
}

if (isMain(import.meta.url)) main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
