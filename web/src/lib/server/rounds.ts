import type { Address } from "viem";
import {
  ROUND_BETTING_WINDOW, ROUND_DURATIONS, aggregatorV3Abi, findSettlementProof, intradayAssetId, normalizeRound, roundCycle,
  oracleAdapterAbi, roundIdOf, roundPayout, stocMoonRoundsAbi, type RawRound, type RoundData, type RoundOutcome,
} from "@stocmoon/core";
import { publicEnv } from "../public-env";
import { cached } from "./cache";
import { chainClient } from "./chain";
import { db } from "./db";
import { getStocks } from "./stocks";

export interface RoundsConfig {
  address: Address;
  feeBps: number;
  betCutoff: number;
  /** seconds before each round starts during which it takes bets */
  bettingWindow: number;
  minBet: string;
  maxBet: string;
  paused: boolean;
}

export interface RoundSlot {
  lockTime: number;
  closeTime: number;
  id: string;
  /** onchain state; null until the first bet */
  round: RoundData | null;
}

export interface DurationRounds {
  duration: number;
  /** duration and round kind (target) both enabled */
  enabled: boolean;
  /** "betting": the next round takes bets (window before it starts) · "starting": last seconds, closed · "live": running */
  phase: "betting" | "starting" | "live";
  /** the round of the current cycle: taking bets, starting, or running */
  current: RoundSlot;
  /** the round before it (finished) */
  previous: RoundSlot;
  bettingClosesAt: number;
  /** when betting opens again (the current round's end) */
  nextBettingOpensAt: number;
}

export interface StockRounds {
  available: boolean;
  reason?: string;
  /** round kind: 0 = UP/DOWN, otherwise the target in basis points */
  target?: number;
  config?: RoundsConfig;
  asset?: Address; // the stock's 24/7 settlement asset
  feed?: Address;
  decimals?: number;
  price?: { answer: string; updatedAt: number } | null;
  /** the 24/7 feed is fresh enough to bet on (OracleAdapter.isTradable) */
  tradable?: boolean;
  /** start price of the live round for `duration` (price in effect at its lock), once locked */
  liveLockPrice?: string | null;
  durations?: DurationRounds[];
  now?: number;
}

export async function roundsConfig(): Promise<RoundsConfig | null> {
  const rounds = publicEnv.rounds;
  if (!rounds) return null;
  const r = await cached("rounds:config", 60_000, async () => {
    const c = chainClient();
    const [feeBps, betCutoff, minBet, maxBet, paused] = (await c.multicall({
      allowFailure: false,
      contracts: (["feeBps", "betCutoff", "minBet", "maxBet", "paused"] as const).map((fn) => ({ address: rounds, abi: stocMoonRoundsAbi, functionName: fn }) as const),
    })) as unknown as [number, number, bigint, bigint, boolean];
    const bettingWindow = Number(await c.readContract({ address: rounds, abi: stocMoonRoundsAbi, functionName: "bettingWindow" }).catch(() => ROUND_BETTING_WINDOW));
    return { address: rounds, feeBps: Number(feeBps), betCutoff: Number(betCutoff), bettingWindow, minBet: minBet.toString(), maxBet: maxBet.toString(), paused };
  });
  return r.value;
}

/**
 * Next / live / previous rounds of one kind (`target`: 0 = UP/DOWN, else a target in bps) for every duration of a
 * stock, plus the live round's start price for `duration`.
 */
export async function stockRounds(token: Address, duration?: number, target = 0): Promise<StockRounds> {
  const cfg = await roundsConfig();
  if (!cfg) return { available: false, reason: "Rounds are not deployed on this network yet." };
  const asset = intradayAssetId(token);
  const c = chainClient();
  return (await cached(`rounds:stock:${asset}:${duration ?? 0}:${target}`, 2_500, async (): Promise<StockRounds> => {
    const info = await c.readContract({ address: publicEnv.oracle!, abi: oracleAdapterAbi, functionName: "getAsset", args: [asset] });
    if (!info.feed || /^0x0{40}$/i.test(info.feed)) return { available: false, reason: "No 24/7 price feed for this stock yet." };
    const now = Number((await c.getBlock()).timestamp);
    const slots = ROUND_DURATIONS.map((d) => {
      const cyc = roundCycle(now, d, cfg.bettingWindow, cfg.betCutoff);
      return { d, cyc, locks: [cyc.lockTime, cyc.lockTime - (d + cfg.bettingWindow)] };
    });
    const ids = slots.flatMap((s) => s.locks.map((l) => roundIdOf(asset, s.d, l, target)));
    const [raw, enabled, latest, targetOn, tradable] = await Promise.all([
      c.multicall({ allowFailure: false, contracts: ids.map((id) => ({ address: cfg.address, abi: stocMoonRoundsAbi, functionName: "getRound", args: [id] }) as const) }),
      c.multicall({ allowFailure: false, contracts: ROUND_DURATIONS.map((d) => ({ address: cfg.address, abi: stocMoonRoundsAbi, functionName: "durationEnabled", args: [d] }) as const) }),
      c.readContract({ address: info.feed, abi: aggregatorV3Abi, functionName: "latestRoundData" }).catch(() => null),
      c.readContract({ address: cfg.address, abi: stocMoonRoundsAbi, functionName: "targetEnabled", args: [target] }),
      c.readContract({ address: publicEnv.oracle!, abi: oracleAdapterAbi, functionName: "isTradable", args: [asset] }).catch(() => false),
    ]);
    const durations: DurationRounds[] = slots.map((s, i) => {
      const slot = (j: number): RoundSlot => {
        const id = ids[i * 2 + j]!;
        const r = (raw as unknown as RawRound[])[i * 2 + j]!;
        const lock = s.locks[j]!;
        return { lockTime: lock, closeTime: lock + s.d, id: id.toString(), round: r.feed && !/^0x0{40}$/i.test(r.feed) ? normalizeRound(id, r) : null };
      };
      return {
        duration: s.d, enabled: Boolean((enabled as unknown as boolean[])[i]) && Boolean(targetOn), phase: s.cyc.phase,
        current: slot(0), previous: slot(1), bettingClosesAt: s.cyc.bettingClosesAt, nextBettingOpensAt: s.cyc.nextBettingOpensAt,
      };
    });
    let liveLockPrice: string | null = null;
    if (duration) {
      const cur = durations.find((x) => x.duration === duration);
      if (cur && cur.phase === "live") {
        liveLockPrice = await findSettlementProof(c, info.feed, BigInt(cur.current.lockTime)).then((p) => p.answer.toString()).catch(() => null);
      }
    }
    const l = latest as readonly [bigint, bigint, bigint, bigint, bigint] | null;
    return {
      available: true, target, tradable: Boolean(tradable), config: cfg, asset, feed: info.feed, decimals: info.decimals, now, durations, liveLockPrice,
      price: l ? { answer: l[1].toString(), updatedAt: Number(l[3]) } : null,
    };
  })).value;
}

export interface UserRoundBet {
  roundId: string;
  symbol: string | null;
  token: string | null;
  iconUrl: string | null;
  duration: number;
  targetBps: number;
  lockTime: number;
  closeTime: number;
  outcome: RoundOutcome;
  up: string;
  down: string;
  upPool: string;
  downPool: string;
  payout: string | null; // final rounds
  claimed: boolean;
  /** price in effect at lock, once the round has locked (feed units) */
  startPrice: string | null;
  feeBps: number;
}

/**
 * Unix time the current rounds contract was deployed: bets on earlier rounds contracts (claimable from the portfolio's
 * "previous rounds contract" box) are left out of these lists.
 */
async function currentContractSince(): Promise<number> {
  if (!publicEnv.roundsDeployBlock) return 0;
  return (await cached("rounds:deployedAt", 86_400_000, async () =>
    Number((await chainClient().getBlock({ blockNumber: BigInt(publicEnv.roundsDeployBlock) })).timestamp))).value;
}

/** A wallet's bets from the indexed rounds tables (newest first). */
export async function userRoundBets(account: Address): Promise<{ available: boolean; bets: UserRoundBet[] }> {
  const sql = db();
  if (!sql || !publicEnv.rounds) return { available: false, bets: [] };
  const rows = await sql<{
    round_id: string; asset: string; feed: string | null; duration: number; target_bps: number; lock_time: Date; outcome: RoundOutcome; up_pool: string; down_pool: string; fee: string;
    up: string; down: string; claimed: boolean;
  }[]>`
    select r.round_id, r.asset, r.feed, r.duration, r.target_bps, r.lock_time, r.outcome, r.up_pool::text, r.down_pool::text, r.fee::text,
      coalesce(sum(b.amount) filter (where b.is_up), 0)::text as up,
      coalesce(sum(b.amount) filter (where not b.is_up), 0)::text as down,
      exists (select 1 from round_claims c where c.chain_id = r.chain_id and c.round_id = r.round_id and c.account = ${account.toLowerCase()}) as claimed
    from round_bets b join rounds r on r.chain_id = b.chain_id and r.round_id = b.round_id
    where b.chain_id = ${publicEnv.chainId} and b.account = ${account.toLowerCase()}
      and r.lock_time >= to_timestamp(${await currentContractSince()})
    group by r.chain_id, r.round_id order by r.lock_time desc limit 200`;
  const stocks = await getStocks().catch(() => null);
  const byPseudo = new Map((stocks?.stocks ?? []).map((s) => [intradayAssetId(s.address).toLowerCase(), s]));
  const int = (v: string) => BigInt(v.split(".")[0]!);
  const now = Math.floor(Date.now() / 1000);
  // start price of open rounds that have locked: the same proof the settlement uses (immutable once found)
  const starts = new Map<string, string | null>();
  await Promise.all(rows.filter((r) => r.outcome === "NONE" && r.feed && r.lock_time.getTime() / 1000 < now).slice(0, 30).map(async (r) => {
    const lock = Math.floor(r.lock_time.getTime() / 1000);
    const v = await cached(`rounds:start:${r.round_id}`, 600_000, () =>
      findSettlementProof(chainClient(), r.feed as Address, BigInt(lock)).then((p) => p.answer.toString())).catch(() => null);
    starts.set(r.round_id, v ? v.value : null);
  }));
  const fee = (await roundsConfig().catch(() => null))?.feeBps ?? 300;
  return {
    available: true,
    bets: rows.map((r) => {
      const s = byPseudo.get(r.asset);
      const lock = Math.floor(r.lock_time.getTime() / 1000);
      const final = r.outcome !== "NONE";
      return {
        roundId: r.round_id, symbol: s?.symbol ?? null, token: s?.address ?? null, iconUrl: s?.iconUrl ?? null, duration: r.duration, targetBps: r.target_bps ?? 0,
        lockTime: lock, closeTime: lock + r.duration, outcome: r.outcome, up: int(r.up).toString(), down: int(r.down).toString(),
        upPool: int(r.up_pool).toString(), downPool: int(r.down_pool).toString(),
        payout: final ? roundPayout(r.outcome, int(r.up), int(r.down), int(r.up_pool), int(r.down_pool), int(r.fee)).toString() : null,
        claimed: r.claimed, startPrice: starts.get(r.round_id) ?? null, feeBps: fee,
      };
    }),
  };
}
