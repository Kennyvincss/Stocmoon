"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, useReadContracts } from "wagmi";
import { erc20Abi, maxUint256, type Address } from "viem";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import {
  DURATION_LABELS, feedToNumber, payoutMultiplier, roundSideLabels, stocMoonRoundsAbi, targetLabel, targetPrice,
} from "@stocmoon/core";
import type { StockView } from "@/lib/server/stocks";
import type { RoundSlot, StockRounds, UserRoundBet } from "@/lib/server/rounds";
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

/** "42 seconds", "3m 05s", "2h 14m" — seconds precision while it matters. */
function secondsText(left: number): string {
  const s = Math.max(0, Math.ceil(left));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

function Ticking({ to }: { to: number }) {
  const now = useNow(250) / 1000;
  return <span className="tabular">{secondsText(to - now)}</span>;
}
const big = (v: string | undefined | null) => BigInt(v ?? "0");
const mult = (m: number | null) => (m === null ? "—" : `${m.toFixed(2)}×`);

const TARGETS = [50, 100, 200, -50, -100, -200];
/** extra seconds before the contract's cutoff when the site stops taking bets (wallet + block time) */
const SAFETY_SECONDS = 15;

async function getRounds(token: string, duration: number, target: number): Promise<StockRounds> {
  const r = await fetch(`/api/rounds/${token}?duration=${duration}&target=${target}`);
  return (await r.json()) as StockRounds;
}

/**
 * Parimutuel rounds for one stock: pick a duration, bet UP or DOWN on the next round before it locks, watch the live
 * round, claim from finished rounds. Pools, payouts and claims come straight from the StocMoonRounds contract.
 */
export function RoundsPanel({ stock }: { stock: StockView }) {
  const [duration, setDuration] = useState(300);
  const [target, setTarget] = useState(0); // 0 = UP/DOWN; otherwise a "big move" target in bps
  const [lastTarget, setLastTarget] = useState(100);
  const q = useQuery({
    queryKey: ["rounds", stock.address.toLowerCase(), duration, target],
    queryFn: () => getRounds(stock.address, duration, target),
    refetchInterval: 3_000,
  });
  const data = q.data;
  const d = data?.durations?.find((x) => x.duration === duration);

  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1 rounded-full bg-surface-2 p-1 text-sm font-medium">
            {[{ id: 0, name: "UP / DOWN" }, { id: 1, name: "Big move" }].map((k) => {
              const active = k.id === 0 ? target === 0 : target !== 0;
              return (
                <button key={k.id} onClick={() => setTarget(k.id === 0 ? 0 : lastTarget)}
                  className={cn("rounded-full px-3 py-1.5 transition-colors", active ? "bg-accent text-accent-fg" : "text-muted hover:text-text")}>
                  {k.name}
                </button>
              );
            })}
          </div>
          {target !== 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted">Target move:</span>
              {TARGETS.map((t) => (
                <button key={t} onClick={() => { setTarget(t); setLastTarget(t); }}
                  className={cn("rounded-full px-2.5 py-1 text-xs font-semibold transition-colors",
                    target === t ? (t > 0 ? "bg-up-soft text-up ring-1 ring-up" : "bg-down-soft text-down ring-1 ring-down") : "bg-surface-2 text-muted hover:text-text")}>
                  {targetLabel(t)}
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between text-xs text-muted">
            <span>Round length</span>
            <span>Open 24/7 · winners share the losing pool</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(data?.durations ?? [300, 900, 1800, 3600, 14400, 86400, 604800, 2592000].map((x) => ({ duration: x, enabled: true, current: null }))).map((x) => {
              const pooled = x.current && x.current.round ? big(x.current.round.upPool) + big(x.current.round.downPool) > 0n : false;
              return (
                <button key={x.duration} disabled={!x.enabled} onClick={() => setDuration(x.duration)}
                  className={cn("relative rounded-full px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35",
                    duration === x.duration ? "bg-accent text-accent-fg" : "bg-surface-2 text-muted hover:text-text")}>
                  {label(x.duration)}
                  {pooled && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-up" title="This round has bets" />}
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
            {d.phase === "live" ? (
              <>
                <LiveRound data={data} slot={d.current} target={target} />
                <div className="rounded-2xl border border-dashed border-border p-4 text-center">
                  <div className="text-xs text-muted">Round in progress — no bets until it ends</div>
                  <div className="mt-1 font-semibold">Next round opens for betting in <Ticking to={d.nextBettingOpensAt} /></div>
                </div>
              </>
            ) : (
              <NextRound stock={stock} data={data} slot={d.current} duration={duration} target={target} />
            )}
            <MyPositions stock={stock} data={data} />
            <PreviousRound data={data} slot={d.previous} target={target} />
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

function Pools({ up, down, feeBps, target, extraSide, extra = 0n }: { up: bigint; down: bigint; feeBps: number; target: number; extraSide?: "UP" | "DOWN"; extra?: bigint }) {
  const names = roundSideLabels(target);
  const total = up + down;
  const upShare = total > 0n ? Number((up * 1000n) / total) / 10 : 50;
  return (
    <div className="space-y-1.5">
      <div className="flex h-2 overflow-hidden rounded-full bg-surface-2">
        <div className="bg-up" style={{ width: `${upShare}%` }} />
        <div className="bg-down" style={{ width: `${100 - upShare}%` }} />
      </div>
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-xs">
        <span className="text-up">{names.up} {fmtUsdc(up)} · pays {mult(payoutMultiplier("UP", up, down, feeBps, extraSide === "UP" ? extra : 0n))}</span>
        <span className="text-down">{names.down} {fmtUsdc(down)} · pays {mult(payoutMultiplier("DOWN", up, down, feeBps, extraSide === "DOWN" ? extra : 0n))}</span>
      </div>
    </div>
  );
}

function NextRound({ stock, data, slot, duration, target }: { stock: StockView; data: StockRounds; slot: RoundSlot; duration: number; target: number }) {
  const names = roundSideLabels(target);
  const sym = stock.symbol.replace(/c$/, "");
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
  // the contract stops bets `betCutoff` seconds before the start; the site stops 15s earlier still, so the wallet
  // confirmation and the block have time to land before the window closes
  const closesAt = slot.lockTime - cfg.betCutoff - SAFETY_SECONDS;
  const open = now < closesAt && !cfg.paused;
  const startsIn = slot.lockTime - now;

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
    if (!open) return cfg.paused ? "Betting is paused" : "Betting closed for this round — the next window opens after it";
    if (data.tradable === false) return "Price feed not updating — betting paused";
    if (!units || units <= 0n) return "Enter an amount";
    if (units < min) return `Minimum bet ${fmtUsdc(min)}`;
    if (max > 0n && units > max) return `Maximum bet ${fmtUsdc(max)}`;
    if (balance !== undefined && units > balance) return "Insufficient USDC balance";
    return null;
  }, [open, cfg.paused, data.tradable, units, min, max, balance]);
  const needsApproval = units !== null && allowance !== undefined && units > allowance;
  const est = units && units > 0n ? payoutMultiplier(side, up, down, cfg.feeBps, units) : null;

  return (
    <div className="space-y-3 rounded-2xl border border-border p-4">
      <div className="space-y-1 text-center">
        <div className="text-xs text-muted">Next round · {label(duration)}{target ? ` · ${targetLabel(target)}` : ""}</div>
        <div className={cn("text-lg font-semibold", startsIn <= 10 && "text-warn")}>
          {startsIn > 0 ? <>Next round starting in <Ticking to={slot.lockTime} />…</> : "Starting…"}
        </div>
        <div className="text-xs text-muted">{open ? <>Betting closes in <Ticking to={closesAt} /></> : "Betting closed"}</div>
      </div>
      {target !== 0 && (
        <div className="rounded-xl bg-surface-2 px-3 py-2 text-sm">
          Will {sym} move <b className={target > 0 ? "text-up" : "text-down"}>{targetLabel(target)}</b> or more from its start price
          within {label(duration)}? <span className="text-muted">YES pays big when the move is unlikely; your loss is capped at your stake.</span>
        </div>
      )}
      {data.tradable === false && (
        <Notice>
          The 24/7 price for {sym} hasn&apos;t updated for a while, so the contract isn&apos;t accepting bets (it never
          lets you bet on a stale price). Betting reopens automatically as soon as the price feed is updating again.
        </Notice>
      )}
      <Pools up={up} down={down} feeBps={cfg.feeBps} target={target} extraSide={side} extra={units ?? 0n} />
      <div className="grid grid-cols-2 gap-2">
        {(["UP", "DOWN"] as const).map((s) => (
          <button key={s} onClick={() => setSide(s)}
            className={cn("flex items-center justify-center gap-1 rounded-2xl border px-4 py-3 text-lg font-semibold transition-colors",
              side === s ? (s === "UP" ? "border-up bg-up-soft text-up" : "border-down bg-down-soft text-down") : "border-border hover:bg-surface-2",
              s === "UP" ? "text-up" : "text-down")}>
            {target === 0 && (s === "UP" ? <ArrowUpRight className="h-5 w-5" /> : <ArrowDownRight className="h-5 w-5" />)}{s === "UP" ? names.up : names.down}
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
          ? <>If {side === "UP" ? names.up : names.down} wins and the pools stay like this: <b className="text-text">{fmtUsdc((units * BigInt(Math.round(est * 1e6))) / 1_000_000n)}</b> ({mult(est)}). Pools keep changing until the round locks.</>
          : <>Nobody is on the other side yet — if that stays so, the round refunds everyone.</>}
        {" "}Fee: {cfg.feeBps / 100}% of the losing pool only.
      </div>
      {!isConnected ? <Notice tone="neutral">Connect a wallet to bet.</Notice> : !access.canTrade ? <EligibilityGate compact /> : (
        <Button className="w-full" disabled={Boolean(reason) || tx.busy || approveTx.busy} onClick={async () => {
          // one click: approve USDC for the rounds contract once (if needed), then place the bet
          if (needsApproval) {
            const ok = await approveTx.send({ address: publicEnv.usdc!, abi: erc20Abi, functionName: "approve", args: [cfg.address, maxUint256] });
            if (!ok) return;
            await acct.refetch();
          }
          await tx.send({
            address: cfg.address, abi: stocMoonRoundsAbi, functionName: "bet",
            args: [data.asset as Address, duration, BigInt(slot.lockTime), target, side === "UP", units!],
          });
          await acct.refetch();
        }}>
          {approveTx.busy ? "Step 1 of 2: approve USDC in your wallet…" : tx.busy ? (needsApproval ? "Step 2 of 2: confirm the bet…" : "Confirm the bet in your wallet…")
            : reason ?? `${needsApproval ? "Approve & bet" : "Bet"} ${fmtUsdc(units!)} on ${side === "UP" ? names.up : names.down}`}
        </Button>
      )}
      {needsApproval && !reason && !tx.busy && !approveTx.busy && (
        <p className="text-[11px] text-muted">First bet: your wallet asks twice — once to let StocMoon use your USDC (only this time), then for the bet.</p>
      )}
      {(mine && (mine.up > 0n || mine.down > 0n)) && (
        <div className="text-xs">Your bet: {mine.up > 0n && <span className="text-up">{names.up} {fmtUsdc(mine.up)} </span>}{mine.down > 0n && <span className="text-down">{names.down} {fmtUsdc(mine.down)}</span>}</div>
      )}
      <TxStatusLine tx={approveTx} labels={{ success: "USDC approved — now confirm the bet." }} />
      <TxStatusLine tx={tx} labels={{ success: "Bet placed onchain." }} />
      <p className="text-[11px] text-muted">
        Start price = {sym}&apos;s 24/7 price at lock, end price = the price {label(duration)} later; both are proved onchain.
        {target === 0 ? " Tie or one-sided round = full refund." : ` YES wins if the end price is at or ${target > 0 ? "above" : "below"} start × ${(1 + target / 10_000).toFixed(target % 100 ? 3 : 2)}. One-sided round = full refund.`}
      </p>
    </div>
  );
}

function LiveRound({ data, slot, target }: { data: StockRounds; slot: RoundSlot; target: number }) {
  const names = roundSideLabels(target);
  const [mine] = useMyBets([slot.id]);
  const dec = data.decimals ?? 8;
  const start = data.liveLockPrice ? feedToNumber(data.liveLockPrice, dec) : null;
  const nowPx = data.price ? feedToNumber(data.price.answer, dec) : null;
  const up = big(slot.round?.upPool), down = big(slot.round?.downPool);
  const goal = start !== null && target ? targetPrice(start, target) : null;
  const leading = start !== null && nowPx !== null
    ? target === 0
      ? (nowPx > start ? "UP" : nowPx < start ? "DOWN" : "TIE")
      : ((target > 0 ? nowPx >= goal! : nowPx <= goal!) ? "YES" : "NO")
    : null;
  return (
    <div className="space-y-2 rounded-2xl border border-border p-4">
      <div className="flex items-center justify-between">
        <div className="font-semibold">Live round</div>
        <div className="text-xs text-muted">Ends in <Countdown to={slot.closeTime} /></div>
      </div>
      <div className="grid grid-cols-2 gap-2 text-sm">
        <div><div className="text-xs text-muted">Start price{goal !== null ? " → target" : ""}</div>{start !== null ? fmtUsd(start) : "—"}{goal !== null ? ` → ${fmtUsd(goal)}` : ""}</div>
        <div><div className="text-xs text-muted">Now</div>
          <span className={cn(leading === "UP" || leading === "YES" ? "text-up" : leading === "DOWN" || leading === "NO" ? "text-down" : "")}>{nowPx !== null ? fmtUsd(nowPx) : "—"} {leading && leading !== "TIE" ? `· ${leading} leading` : ""}</span>
        </div>
      </div>
      {!slot.round ? (
        <div className="text-xs text-muted">Nobody bet in this round. Betting opens again for the next one when it ends.</div>
      ) : (
        <>
          <Pools up={up} down={down} feeBps={slot.round.feeBps} target={target} />
          {mine && (mine.up > 0n || mine.down > 0n) && (
            <div className="text-xs">Your bet: {mine.up > 0n && <span className="text-up">{names.up} {fmtUsdc(mine.up)} </span>}{mine.down > 0n && <span className="text-down">{names.down} {fmtUsdc(mine.down)}</span>}</div>
          )}
        </>
      )}
    </div>
  );
}

function PreviousRound({ data, slot, target }: { data: StockRounds; slot: RoundSlot; target: number }) {
  const names = roundSideLabels(target);
  const [mine] = useMyBets([slot.id]);
  const tx = useTx();
  const r = slot.round;
  const dec = data.decimals ?? 8;
  if (!r) return null;
  const outcome = r.outcome === "NONE" ? "Settling…" : r.outcome === "REFUND" ? "Refunded (tie or one-sided)" : r.outcome === "INVALID" ? "Void — refunded"
    : `${r.outcome === "UP" ? names.up : names.down} won${target ? (r.outcome === "UP" ? " · target reached" : " · target missed") : ""}`;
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

/**
 * Every open position this wallet has on this stock (any duration, UP/DOWN or Big move), with its phase, the start
 * price once locked, whether it is currently winning, and a claim button when a finished round pays out.
 */
function MyPositions({ stock, data }: { stock: StockView; data: StockRounds }) {
  const { address } = useAccount();
  const tx = useTx();
  const nowMs = useNow(1_000);
  const now = Math.floor(nowMs / 1000);
  const q = useQuery({
    queryKey: ["round-bets", address?.toLowerCase()],
    queryFn: async () => (await (await fetch(`/api/rounds/bets/${address}`)).json()) as { available: boolean; bets: UserRoundBet[] },
    enabled: Boolean(address),
    refetchInterval: 8_000,
  });
  const mine = (q.data?.bets ?? []).filter((b) =>
    b.token?.toLowerCase() === stock.address.toLowerCase() &&
    (b.outcome === "NONE" || (!b.claimed && b.payout !== null && BigInt(b.payout) > 0n)));
  if (!address || !mine.length) return null;
  const dec = data.decimals ?? 8;
  const nowPx = data.price ? feedToNumber(data.price.answer, dec) : null;
  const cutoff = data.config?.betCutoff ?? 10;
  // indicative P&L of the locked rounds if they ended at the current price (pools are final once locked)
  let ifEnded: bigint | null = null;
  for (const b of mine) {
    if (b.outcome !== "NONE" || !b.startPrice || nowPx === null || now + cutoff < b.lockTime) continue;
    const up = BigInt(b.up), down = BigInt(b.down);
    const side: "UP" | "DOWN" = up >= down ? "UP" : "DOWN";
    const stake = up + down;
    const start = feedToNumber(b.startPrice, dec);
    const goal = b.targetBps ? targetPrice(start, b.targetBps) : null;
    const winning = b.targetBps === 0 ? (nowPx > start ? "UP" : nowPx < start ? "DOWN" : null) : ((b.targetBps > 0 ? nowPx >= goal! : nowPx <= goal!) ? "UP" : "DOWN");
    const m = payoutMultiplier(side, BigInt(b.upPool), BigInt(b.downPool), b.feeBps);
    const pnl = winning === null || m === null ? 0n : winning === side ? (stake * BigInt(Math.round(m * 1e6))) / 1_000_000n - stake : -stake;
    ifEnded = (ifEnded ?? 0n) + pnl;
  }

  return (
    <div className="space-y-2 rounded-2xl border border-accent/40 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-semibold">Your positions in {stock.symbol.replace(/c$/, "")}</div>
          {ifEnded !== null && (
            <div className="text-xs text-muted">
              If the live rounds ended now: <span className={cn("tabular font-medium", ifEnded > 0n ? "text-up" : ifEnded < 0n ? "text-down" : "")}>{fmtUsdc(ifEnded, { signed: true })}</span>
            </div>
          )}
        </div>
        <div className="text-xs text-muted">{mine.length} open</div>
      </div>
      <div className="divide-y divide-border">
        {mine.map((b) => {
          const names = roundSideLabels(b.targetBps);
          const up = BigInt(b.up), down = BigInt(b.down);
          const side: "UP" | "DOWN" = up >= down ? "UP" : "DOWN";
          const stake = up + down;
          const start = b.startPrice ? feedToNumber(b.startPrice, dec) : null;
          const goal = start !== null && b.targetBps ? targetPrice(start, b.targetBps) : null;
          const winningSide = start === null || nowPx === null ? null
            : b.targetBps === 0 ? (nowPx > start ? "UP" : nowPx < start ? "DOWN" : null)
            : ((b.targetBps > 0 ? nowPx >= goal! : nowPx <= goal!) ? "UP" : "DOWN");
          const m = payoutMultiplier(side, BigInt(b.upPool), BigInt(b.downPool), b.feeBps);
          const phase = b.outcome !== "NONE" ? "final" : now + cutoff < b.lockTime ? "betting" : now <= b.closeTime ? "live" : "settling";
          return (
            <div key={b.roundId} className="space-y-1 py-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="font-medium">{label(b.duration)}</span>{" "}
                  {b.targetBps ? <span className="text-muted">{targetLabel(b.targetBps)} </span> : null}
                  <span className={side === "UP" ? "text-up" : "text-down"}>{side === "UP" ? names.up : names.down}</span>{" "}
                  <span className="tabular">{fmtUsdc(stake)}</span>
                </div>
                <div className="text-xs text-muted">
                  {phase === "betting" && <>Starts in <Countdown to={b.lockTime} /></>}
                  {phase === "live" && <>Ends in <Countdown to={b.closeTime} /></>}
                  {phase === "settling" && "Settling…"}
                  {phase === "final" && (b.outcome === "REFUND" || b.outcome === "INVALID" ? "Refund" : "Won")}
                </div>
              </div>
              {phase === "live" && (
                <div className="flex flex-wrap justify-between gap-x-3 text-xs">
                  <span className="text-muted">Start {start !== null ? fmtUsd(start) : "—"}{goal !== null ? ` → target ${fmtUsd(goal)}` : ""} · now {nowPx !== null ? fmtUsd(nowPx) : "—"}</span>
                  {winningSide && <span className={winningSide === side ? "text-up" : "text-down"}>{winningSide === side ? "Winning" : "Losing"} right now</span>}
                </div>
              )}
              {(phase === "betting" || phase === "live") && (
                <div className="text-xs text-muted">If {side === "UP" ? names.up : names.down} wins: about {m === null ? "a refund (no one on the other side yet)" : `${fmtUsdc((stake * BigInt(Math.round(m * 1e6))) / 1_000_000n)} (${mult(m)})`}</div>
              )}
              {phase === "final" && b.payout && (
                <Button size="sm" className="w-full" disabled={tx.busy} onClick={() =>
                  tx.send({ address: data.config!.address, abi: stocMoonRoundsAbi, functionName: "claim", args: [[BigInt(b.roundId)]] })}>
                  Claim {fmtUsdc(BigInt(b.payout))}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <TxStatusLine tx={tx} labels={{ success: "Claimed." }} />
      <p className="text-[11px] text-muted">New bets show up here within a few seconds of confirming.</p>
    </div>
  );
}
