import { encodeAbiParameters, keccak256, type Address } from "viem";

/**
 * Parimutuel UP/DOWN rounds (StocMoonRounds). Each (asset, duration) has a fixed UTC grid: the round locking at L
 * (a multiple of `duration`) takes bets from L − duration until L − cutoff, then runs to L + duration.
 */
export const ROUND_DURATIONS = [300, 900, 1800, 3600, 14400, 86400, 604800, 2592000] as const;

/** Deployed StocMoonRounds per chain (NEXT_PUBLIC_ROUNDS_ADDRESS / ROUNDS_ADDRESS override it). */
export const ROUNDS_ADDRESSES: Record<number, Address | undefined> = {
  84532: undefined,
};
/** Block the rounds contract was deployed in (indexing starts there). */
export const ROUNDS_DEPLOY_BLOCKS: Record<number, number | undefined> = {
  84532: undefined,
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
    maxStaleness: Number(r.maxStaleness), feeBps: Number(r.feeBps), outcome: ROUND_OUTCOMES[Number(r.outcome)] ?? "NONE",
    index: Number(r.index), upPool: r.upPool.toString(), downPool: r.downPool.toString(), fee: r.fee.toString(),
    lockPrice: r.lockPrice.toString(), closePrice: r.closePrice.toString(),
  };
}

/** Same id the contract computes: keccak256(abi.encode(asset, duration, lockTime)). */
export function roundIdOf(asset: Address, duration: number, lockTime: number | bigint): bigint {
  return BigInt(keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint32" }, { type: "uint64" }], [asset.toLowerCase() as Address, duration, BigInt(lockTime)])));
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
