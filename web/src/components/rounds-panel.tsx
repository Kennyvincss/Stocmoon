"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, useReadContracts } from "wagmi";
import { erc20Abi, type Address } from "viem";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { DURATION_LABELS, feedToNumber, payoutMultiplier, stocMoonRoundsAbi } from "@stocmoon/core";
import type { StockView } from "@/lib/server/stocks";
import type { RoundSlot, StockRounds } from "@/lib/server/rounds";
import { publicEnv } from "@/lib/public-env";
import { fmtUsd, fmtUsdc, parseUsdcInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useTx } from "@/hooks/useTx";
import { useNow } from "@/hooks/useNow";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Countdown, Notice, TxStatusLine } from "@/components/common";
import { EligibilityGate, useTradingAccess } from "@/components/eligibility";

const label = (d: number) => DURATION_LABELS[d] ?? `${Math.round(d / 60)}m`;
const big = (v: string | undefined | null) => BigInt(v ?? "0");
const mult = (m: number | null) => (m === null ? "—" : `${m.toFixed(2)}×`);

async function getRounds(token: string, duration: number): Promise<StockRounds> {
  const r = await fetch(`/api/rounds/${token}?duration=${duration}`);
  return (await r.json()) as StockRounds;
}

/**
 * Parimutuel rounds for one stock: pick a duration, bet UP or DOWN on the next round before it locks, watch the live
 * round, claim from finished rounds. Pools, payouts and claims come straight from the StocMoonRounds contract.
 */
export function RoundsPanel({ stock }: { stock: StockView }) {
  const [duration, setDuration] = useState(300);
  const q = useQuery({ queryKey: ["rounds", stock.address.toLowerCase(), duration], queryFn: () => getRounds(stock.address, duration), refetchInterval: 3_000 });
  const data = q.data;
  const d = data?.durations?.find((x) => x.duration === duration);

  return (
    <Card>
      <CardContent className="space-y-4">
        <div>
          <div className="mb-2 flex items-center justify-between text-xs text-muted">
            <span>Round length</span>
            <span>Open 24/7 · winners share the losing pool</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(data?.durations ?? [300, 900, 1800, 3600, 14400, 86400, 604800, 2592000].map((x) => ({ duration: x, enabled: true, next: null }))).map((x) => {
              const pooled = x.next && x.next.round ? big(x.next.round.upPool) + big(x.next.round.downPool) > 0n : false;
              return (
                <button key={x.duration} disabled={!x.enabled} onClick={() => setDuration(x.duration)}
                  className={cn("relative rounded-full px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35",
                    duration === x.duration ? "bg-accent text-accent-fg" : "bg-surface-2 text-muted hover:text-text")}>
                  {label(x.duration)}
                  {pooled && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-up" title="Bets in the next round" />}
                </button>
              );
            })}
          </div>
        </div>

        {q.isLoading ? <Skeleton className="h-64 w-full" /> : !data?.available ? (
          <Notice tone="neutral">{data?.reason ?? "Rounds are not available right now."}</Notice>
        ) : !d || !d.enabled ? (
          <Notice tone="neutral">{label(duration)} rounds are not enabled.</Notice>
        ) : (
          <>
            <NextRound stock={stock} data={data} slot={d.next} duration={duration} />
            <LiveRound data={data} slot={d.live} />
            <PreviousRound data={data} slot={d.previous} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function useMyBets(ids: string[]) {
  const { address } = useAccount();
  const rounds = publicEnv.rounds;
  const r = useReadContracts({
    contracts: address && rounds ? ids.flatMap((id) => [
      { address: rounds, abi: stocMoonRoundsAbi, functionName: "betOf", args: [BigInt(id), address] },
      { address: rounds, abi: stocMoonRoundsAbi, functionName: "claimable", args: [BigInt(id), address] },
    ]) : [],
    query: { enabled: Boolean(address && rounds && ids.length), refetchInterval: 6_000 },
  });
  return ids.map((_, i) => {
    const bet = r.data?.[i * 2]?.result as { up: bigint; down: bigint; claimed: boolean } | undefined;
    return { up: bet?.up ?? 0n, down: bet?.down ?? 0n, claimed: bet?.claimed ?? false, claimable: (r.data?.[i * 2 + 1]?.result as bigint | undefined) ?? 0n };
  });
}

function Pools({ up, down, feeBps, extraSide, extra = 0n }: { up: bigint; down: bigint; feeBps: number; extraSide?: "UP" | "DOWN"; extra?: bigint }) {
  const total = up + down;
  const upShare = total > 0n ? Number((up * 1000n) / total) / 10 : 50;
  return (
    <div className="space-y-1.5">
      <div className="flex h-2 overflow-hidden rounded-full bg-surface-2">
        <div className="bg-up" style={{ width: `${upShare}%` }} />
        <div className="bg-down" style={{ width: `${100 - upShare}%` }} />
      </div>
      <div className="flex justify-between text-xs">
        <span className="text-up">UP {fmtUsdc(up)} · pays {mult(payoutMultiplier("UP", up, down, feeBps, extraSide === "UP" ? extra : 0n))}</span>
        <span className="text-down">DOWN {fmtUsdc(down)} · pays {mult(payoutMultiplier("DOWN", up, down, feeBps, extraSide === "DOWN" ? extra : 0n))}</span>
      </div>
    </div>
  );
}

function NextRound({ stock, data, slot, duration }: { stock: StockView; data: StockRounds; slot: RoundSlot; duration: number }) {
  const { address, isConnected } = useAccount();
  const access = useTradingAccess();
  const cfg = data.config!;
  const [side, setSide] = useState<"UP" | "DOWN">("UP");
  const [amount, setAmount] = useState("5");
  const units = parseUsdcInput(amount);
  const tx = useTx();
  const approveTx = useTx();
  const now = useNow(1_000) / 1000;
  const [mine] = useMyBets([slot.id]);
  const up = big(slot.round?.upPool), down = big(slot.round?.downPool);
  const closesAt = slot.lockTime - cfg.betCutoff;
  const open = now < closesAt && !cfg.paused;

  const acct = useReadContracts({
    contracts: address && publicEnv.usdc ? [
      { address: publicEnv.usdc, abi: erc20Abi, functionName: "balanceOf", args: [address] },
      { address: publicEnv.usdc, abi: erc20Abi, functionName: "allowance", args: [address, cfg.address] },
    ] : [],
    query: { enabled: Boolean(address), refetchInterval: 10_000 },
  });
  const balance = acct.data?.[0]?.result as bigint | undefined;
  const allowance = acct.data?.[1]?.result as bigint | undefined;
  const min = big(cfg.minBet), max = big(cfg.maxBet);
  const reason = useMemo(() => {
    if (!open) return cfg.paused ? "Betting is paused" : "Betting closed — the next round opens in a moment";
    if (!units || units <= 0n) return "Enter an amount";
    if (units < min) return `Minimum bet ${fmtUsdc(min)}`;
    if (max > 0n && units > max) return `Maximum bet ${fmtUsdc(max)}`;
    if (balance !== undefined && units > balance) return "Insufficient USDC balance";
    return null;
  }, [open, cfg.paused, units, min, max, balance]);
  const needsApproval = units !== null && allowance !== undefined && units > allowance;
  const est = units && units > 0n ? payoutMultiplier(side, up, down, cfg.feeBps, units) : null;

  return (
    <div className="space-y-3 rounded-2xl border border-border p-4">
      <div className="flex items-center justify-between">
        <div className="font-semibold">Next round · {label(duration)}</div>
        <div className="text-xs text-muted">{open ? <>Betting closes in <Countdown to={closesAt} /></> : "Locking…"}</div>
      </div>
      <Pools up={up} down={down} feeBps={cfg.feeBps} extraSide={side} extra={units ?? 0n} />
      <div className="grid grid-cols-2 gap-2">
        {(["UP", "DOWN"] as const).map((s) => (
          <button key={s} onClick={() => setSide(s)}
            className={cn("flex items-center justify-center gap-1 rounded-2xl border px-4 py-3 text-lg font-semibold transition-colors",
              side === s ? (s === "UP" ? "border-up bg-up-soft text-up" : "border-down bg-down-soft text-down") : "border-border hover:bg-surface-2",
              s === "UP" ? "text-up" : "text-down")}>
            {s === "UP" ? <ArrowUpRight className="h-5 w-5" /> : <ArrowDownRight className="h-5 w-5" />}{s}
          </button>
        ))}
      </div>
      <label className="block text-xs text-muted">
        Amount (USDC)
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal"
          className="mt-1 w-full rounded-xl border border-border bg-surface-2 px-3 py-2 text-base text-text outline-none focus:border-accent" />
      </label>
      <div className="text-xs text-muted">
        {est !== null && units
          ? <>If {side} wins and the pools stay like this: <b className="text-text">{fmtUsdc((units * BigInt(Math.round(est * 1e6))) / 1_000_000n)}</b> ({mult(est)}). Pools keep changing until the round locks.</>
          : <>Nobody is on the other side yet — if that stays so, the round refunds everyone.</>}
        {" "}Fee: {cfg.feeBps / 100}% of the losing pool only.
      </div>
      {!isConnected ? <Notice tone="neutral">Connect a wallet to bet.</Notice> : !access.canTrade ? <EligibilityGate compact /> : needsApproval ? (
        <Button className="w-full" disabled={approveTx.busy || !units} onClick={async () => {
          await approveTx.send({ address: publicEnv.usdc!, abi: erc20Abi, functionName: "approve", args: [cfg.address, units!] });
          await acct.refetch();
        }}>Approve {units ? fmtUsdc(units) : ""}</Button>
      ) : (
        <Button className="w-full" disabled={Boolean(reason) || tx.busy} onClick={async () => {
          await tx.send({
            address: cfg.address, abi: stocMoonRoundsAbi, functionName: "bet",
            args: [data.asset as Address, duration, BigInt(slot.lockTime), side === "UP", units!],
          });
          await acct.refetch();
        }}>{reason ?? `Bet ${fmtUsdc(units!)} on ${side}`}</Button>
      )}
      {(mine && (mine.up > 0n || mine.down > 0n)) && (
        <div className="text-xs">Your bet: {mine.up > 0n && <span className="text-up">UP {fmtUsdc(mine.up)} </span>}{mine.down > 0n && <span className="text-down">DOWN {fmtUsdc(mine.down)}</span>}</div>
      )}
      <TxStatusLine tx={approveTx} />
      <TxStatusLine tx={tx} labels={{ success: "Bet placed onchain." }} />
      <p className="text-[11px] text-muted">
        Start price = {stock.symbol.replace(/c$/, "")}&apos;s 24/7 price at lock, end price = the price {label(duration)} later; both are proved onchain.
        Tie or one-sided round = full refund.
      </p>
    </div>
  );
}

function LiveRound({ data, slot }: { data: StockRounds; slot: RoundSlot }) {
  const [mine] = useMyBets([slot.id]);
  const dec = data.decimals ?? 8;
  const start = data.liveLockPrice ? feedToNumber(data.liveLockPrice, dec) : null;
  const nowPx = data.price ? feedToNumber(data.price.answer, dec) : null;
  const up = big(slot.round?.upPool), down = big(slot.round?.downPool);
  const leading = start !== null && nowPx !== null ? (nowPx > start ? "UP" : nowPx < start ? "DOWN" : "TIE") : null;
  return (
    <div className="space-y-2 rounded-2xl border border-border p-4">
      <div className="flex items-center justify-between">
        <div className="font-semibold">Live round</div>
        <div className="text-xs text-muted">Ends in <Countdown to={slot.closeTime} /></div>
      </div>
      {!slot.round ? <div className="text-sm text-muted">No bets in this round.</div> : (
        <>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div><div className="text-xs text-muted">Start price</div>{start !== null ? fmtUsd(start) : "—"}</div>
            <div><div className="text-xs text-muted">Now</div>
              <span className={cn(leading === "UP" ? "text-up" : leading === "DOWN" ? "text-down" : "")}>{nowPx !== null ? fmtUsd(nowPx) : "—"} {leading && leading !== "TIE" ? `· ${leading} leading` : ""}</span>
            </div>
          </div>
          <Pools up={up} down={down} feeBps={slot.round.feeBps} />
          {mine && (mine.up > 0n || mine.down > 0n) && (
            <div className="text-xs">Your bet: {mine.up > 0n && <span className="text-up">UP {fmtUsdc(mine.up)} </span>}{mine.down > 0n && <span className="text-down">DOWN {fmtUsdc(mine.down)}</span>}</div>
          )}
        </>
      )}
    </div>
  );
}

function PreviousRound({ data, slot }: { data: StockRounds; slot: RoundSlot }) {
  const [mine] = useMyBets([slot.id]);
  const tx = useTx();
  const r = slot.round;
  const dec = data.decimals ?? 8;
  if (!r) return null;
  const outcome = r.outcome === "NONE" ? "Settling…" : r.outcome === "REFUND" ? "Refunded (tie or one-sided)" : r.outcome === "INVALID" ? "Void — refunded" : `${r.outcome} won`;
  return (
    <div className="space-y-2 rounded-2xl border border-border p-4 text-sm">
      <div className="flex items-center justify-between">
        <div className="font-semibold">Last round</div>
        <div className={cn("text-xs font-medium", r.outcome === "UP" ? "text-up" : r.outcome === "DOWN" ? "text-down" : "text-muted")}>{outcome}</div>
      </div>
      {r.outcome !== "NONE" && r.lockPrice !== "0" && (
        <div className="text-xs text-muted">{fmtUsd(feedToNumber(r.lockPrice, dec))} → {fmtUsd(feedToNumber(r.closePrice, dec))}</div>
      )}
      {mine && mine.claimable > 0n && !mine.claimed && (
        <Button className="w-full" disabled={tx.busy} onClick={() =>
          tx.send({ address: data.config!.address, abi: stocMoonRoundsAbi, functionName: "claim", args: [[BigInt(slot.id)]] })}>
          Claim {fmtUsdc(mine.claimable)}
        </Button>
      )}
      <TxStatusLine tx={tx} labels={{ success: "Claimed." }} />
    </div>
  );
}
