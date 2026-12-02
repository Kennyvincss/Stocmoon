import { encodeAbiParameters, keccak256, type Address } from "viem";

/**
 * Parimutuel rounds (StocMoonRounds): UP/DOWN rounds and target ("big move") rounds. Each (asset, duration) has a fixed UTC grid: the round locking at L
 * (a multiple of `duration`) takes bets from L − duration until L − cutoff, then runs to L + duration.
 */
export const ROUND_DURATIONS = [300, 900, 1800, 3600, 14400, 86400, 604800, 2592000] as const;

/**
 * Round kinds: 0 = UP/DOWN; otherwise a target in basis points of the start price. In a target round the "UP" pool
 * is YES ("the price reaches start × (1 + target)") and the "DOWN" pool is NO. Enabled onchain by default: ±0.5%, ±1%, ±2%.
 */
export const ROUND_TARGETS = [0, 50, 100, 200, -50, -100, -200] as const;

/** "+1%", "−0.5%"; "" for UP/DOWN rounds. */
export function targetLabel(targetBps: number): string {
  if (!targetBps) return "";
  const pct = Math.abs(targetBps) / 100;
  return `${targetBps > 0 ? "+" : "−"}${pct}%`;
}

/** Side names for a round kind: UP/DOWN, or YES/NO for target rounds. */
export function roundSideLabels(targetBps: number): { up: string; down: string } {
  return targetBps ? { up: "YES", down: "NO" } : { up: "UP", down: "DOWN" };
}

/** The price YES needs in a target round (same rounding-free comparison as the contract). */
export function targetPrice(lockPrice: number, targetBps: number): number {
  return lockPrice * (1 + targetBps / 10_000);
}

/** Deployed StocMoonRounds per chain (NEXT_PUBLIC_ROUNDS_ADDRESS / ROUNDS_ADDRESS override it). */
export const ROUNDS_ADDRESSES: Record<number, Address | undefined> = {
  84532: "0x88a74376E9948e23cb02572a9cEC396d99F73044",
};
/** Block the rounds contract was deployed in (indexing starts there). */
export const ROUNDS_DEPLOY_BLOCKS: Record<number, number | undefined> = {
  84532: 66361495,
};

export const ROUND_OUTCOMES = ["NONE", "UP", "DOWN", "REFUND", "INVALID"] as const;
export type RoundOutcome = (typeof ROUND_OUTCOMES)[number];

export interface RawRound {
  asset: Address;
  feed: Address;
  duration: number;
  lockTime: bigint;
  maxStaleness: number;
  feeBps: number;
  targetBps: number;
  outcome: number;
  index: number;
  upPool: bigint;
  downPool: bigint;
  fee: bigint;
  lockPrice: bigint;
  closePrice: bigint;
}

export interface RoundData {
  id: string; // uint256 as decimal string
  asset: Address;
  feed: Address;
  duration: number;
  lockTime: number;
  closeTime: number;
  maxStaleness: number;
  feeBps: number;
  targetBps: number;
  outcome: RoundOutcome;
  index: number;
  upPool: string;
  downPool: string;
  fee: string;
  lockPrice: string;
  closePrice: string;
}

export function normalizeRound(id: bigint, r: RawRound): RoundData {
  const lock = Number(r.lockTime);
  return {
    id: id.toString(), asset: r.asset, feed: r.feed, duration: Number(r.duration), lockTime: lock, closeTime: lock + Number(r.duration),
    maxStaleness: Number(r.maxStaleness), feeBps: Number(r.feeBps), targetBps: Number(r.targetBps ?? 0), outcome: ROUND_OUTCOMES[Number(r.outcome)] ?? "NONE",
    index: Number(r.index), upPool: r.upPool.toString(), downPool: r.downPool.toString(), fee: r.fee.toString(),
    lockPrice: r.lockPrice.toString(), closePrice: r.closePrice.toString(),
  };
}

/** Same id the contract computes: keccak256(abi.encode(asset, duration, lockTime, targetBps)). */
export function roundIdOf(asset: Address, duration: number, lockTime: number | bigint, targetBps = 0): bigint {
  return BigInt(keccak256(encodeAbiParameters(
    [{ type: "address" }, { type: "uint32" }, { type: "uint64" }, { type: "int16" }],
    [asset.toLowerCase() as Address, duration, BigInt(lockTime), targetBps],
  )));
}

/** Lock time of the round taking bets now (0 inside the cutoff just before a lock). */
export function bettingLockTime(nowSec: number, duration: number, cutoff = 10): number {
  const next = (Math.floor(nowSec / duration) + 1) * duration;
  return nowSec + cutoff < next ? next : 0;
}

/** Lock time of the round that is running now (locked, not yet closed). */
export function liveLockTime(nowSec: number, duration: number): number {
  return Math.floor(nowSec / duration) * duration;
}

export type RoundPhase = "betting" | "live" | "settling" | "final";
export function roundPhase(r: Pick<RoundData, "lockTime" | "closeTime" | "outcome">, nowSec: number, cutoff = 10): RoundPhase {
  if (r.outcome !== "NONE") return "final";
  if (nowSec + cutoff < r.lockTime) return "betting";
  if (nowSec <= r.closeTime) return "live";
  return "settling";
}

/**
 * Estimated payout multiplier for a winning stake if the pools stayed as they are (they change until lock):
 * 1 + (losingPool − fee) / winningPool, including the bettor's own `extra` stake on their side. Null when
 * the other side is empty (the round would be refunded).
 */
export function payoutMultiplier(side: "UP" | "DOWN", upPool: bigint, downPool: bigint, feeBps: number, extra = 0n): number | null {
  const win = (side === "UP" ? upPool : downPool) + extra;
  const lose = side === "UP" ? downPool : upPool;
  if (lose === 0n || win === 0n) return null;
  const fee = (lose * BigInt(feeBps)) / 10_000n;
  return 1 + Number(lose - fee) / Number(win);
}

/** What `stake` on `side` returns (USDC units) for a final outcome; mirrors the contract. */
export function roundPayout(outcome: RoundOutcome, up: bigint, down: bigint, upPool: bigint, downPool: bigint, fee: bigint): bigint {
  if (outcome === "REFUND" || outcome === "INVALID") return up + down;
  if (outcome === "UP") return up === 0n ? 0n : up + (up * (downPool - fee)) / upPool;
  if (outcome === "DOWN") return down === 0n ? 0n : down + (down * (upPool - fee)) / downPool;
  return 0n;
}
