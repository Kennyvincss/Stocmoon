"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { useQuery } from "@tanstack/react-query";
import { useBlockNumber, usePublicClient } from "wagmi";
import { ArrowRight, ArrowDownRight, ArrowUpRight, CheckCircle2, Clock3, Coins, Layers, ShieldCheck } from "lucide-react";
import { DURATION_LABELS, ROUND_BETTING_WINDOW, roundCycle } from "@stocmoon/core";
import { useStocks } from "@/lib/api";
import type { StockView } from "@/lib/server/stocks";
import type { RecentActivity } from "@/app/api/rounds/recent/route";
import { useLivePrice } from "@/components/live-chart";
import { PriceChart } from "@/components/price-chart";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Change, StaleBanner, StockLogo } from "@/components/common";
import { Logo } from "@/components/logo";
import { useNow } from "@/hooks/useNow";
import { fmtUsd, fmtUsdc } from "@/lib/format";
import { cn } from "@/lib/utils";
import { publicEnv } from "@/lib/public-env";
import { appChain } from "@/lib/wagmi";

const FEATURED = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "GOOGL", "META"];
const sym = (s: string) => s.replace(/c$/, "");
const label = (d: number) => DURATION_LABELS[d] ?? `${d}s`;

function ago(t: number, now: number) {
  const s = Math.max(0, Math.floor(now / 1000) - t);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function left(sec: number) {
  const s = Math.max(0, Math.ceil(sec));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export default function Home() {
  const stocks = useStocks();
  const list = stocks.data?.stocks ?? [];
  const featured = FEATURED.map((f) => list.find((s) => sym(s.symbol) === f)).filter((s): s is StockView => Boolean(s));
  const spotlight = featured[0];

  return (
    <div className="space-y-6">
      {/* hero */}
      <section className="relative grid items-center gap-8 overflow-hidden pt-2 md:grid-cols-[1.5fr_1fr]">
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <h1 className="text-[40px] font-medium leading-[1.06] tracking-[-0.035em] text-[var(--headline)] md:text-[64px]">
            Call every stock,
            <br />
            <span className="text-gradient">up or down. 24/7.</span>
          </h1>
          <p className="mt-4 max-w-lg text-[15px] leading-relaxed text-muted">
            Prediction rounds on tokenized stocks — from 5 minutes to 30 days, nights and weekends included. Winners share the
            pool, settled onchain on Base.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button asChild size="lg"><Link href="/markets">Start trading <ArrowRight className="h-4 w-4" /></Link></Button>
            <Button asChild size="lg" variant="outline"><Link href="/guide">Get free test funds</Link></Button>
          </div>
        </motion.div>
        <div className="relative mx-auto hidden h-64 w-64 md:block">
          <div className="orb absolute inset-6 animate-[float_6s_ease-in-out_infinite]">
            <div className="absolute inset-0 flex items-center justify-center opacity-90"><div className="scale-[2.2]"><Logo withText={false} tone="light" /></div></div>
          </div>
          <div className="orb-base absolute -bottom-2 left-1/2 h-10 w-56 -translate-x-1/2 rounded-[50%]" />
        </div>
      </section>

      {stocks.data && <StaleBanner source={stocks.data.source} fetchedAt={stocks.data.fetchedAt} error={stocks.data.error} />}

      {/* dashboard */}
      <section className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <div className="grid gap-4 md:grid-cols-2">
          {spotlight ? <Spotlight stock={spotlight} /> : <Skeleton className="h-80" />}
          <StocksTable stocks={featured.slice(0, 6)} loading={stocks.isLoading} />
          <RoundsClock className="md:col-span-2" />
        </div>
        <div className="grid content-start gap-4">
          <Activity />
          <Network />
        </div>
      </section>

      {/* how it works */}
      <section className="grid gap-4 md:grid-cols-3">
        {[
          { icon: Layers, t: "Pick a stock & round", d: "13 tokenized stocks, rounds from 5 minutes to 30 days. UP/DOWN or a Big move target." },
          { icon: Clock3, t: "Bet in the 3-minute window", d: "Each round takes bets for 3 minutes before it starts. Nobody can bet while it runs." },
          { icon: Coins, t: "Winners share the pool", d: "When it ends, the winning side splits the losing pool. Ties and one-sided rounds refund." },
        ].map(({ icon: Icon, t, d }) => (
          <Card key={t}><CardContent className="space-y-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-accent"><Icon className="h-4 w-4" /></div>
            <div className="font-semibold">{t}</div>
            <div className="text-sm text-muted">{d}</div>
          </CardContent></Card>
        ))}
      </section>

      <section className="flex flex-wrap items-center justify-center gap-x-8 gap-y-2 pt-2 text-sm text-muted">
        <span className="inline-flex items-center gap-2"><ShieldCheck className="h-4 w-4" /> Settled onchain</span>
        <span className="inline-flex items-center gap-2"><Layers className="h-4 w-4" /> Built on Base</span>
        <span className="inline-flex items-center gap-2"><Coins className="h-4 w-4" /> Coinbase tokenized stocks</span>
      </section>
    </div>
  );
}

function Spotlight({ stock }: { stock: StockView }) {
  const live = useLivePrice(stock.address);
  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex items-center gap-2">
          <StockLogo src={stock.iconUrl} symbol={stock.symbol} size={24} />
          <CardTitle>{stock.name.replace(/ \(.*\)$/, "")}</CardTitle>
        </div>
        <Link href={`/stocks/${stock.address}`} className="text-xs text-muted hover:text-text">Trade →</Link>
      </CardHeader>
      <CardContent className="pt-3">
        <div className="tabular text-[28px] font-semibold tracking-tight">{live.data?.price ? fmtUsd(live.data.price) : "…"}</div>
        <div className="mt-3"><PriceChart address={stock.address} /></div>
      </CardContent>
    </Card>
  );
}

function StockLine({ stock }: { stock: StockView }) {
  const live = useLivePrice(stock.address);
  return (
    <Link href={`/stocks/${stock.address}`} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 py-2.5 hover:text-text">
      <span className="flex items-center gap-2 text-sm font-medium">
        <StockLogo src={stock.iconUrl} symbol={stock.symbol} size={24} />{sym(stock.symbol)}
      </span>
      <span className="tabular text-sm">{live.data?.price ? fmtUsd(live.data.price) : "…"}</span>
      <Change value={stock.change24h} className="w-16 text-right text-xs" />
    </Link>
  );
}

function StocksTable({ stocks, loading }: { stocks: StockView[]; loading: boolean }) {
  return (
    <Card>
      <CardHeader><CardTitle>Tokenized stocks</CardTitle><Link href="/markets" className="text-xs text-muted hover:text-text">View all →</Link></CardHeader>
      <CardContent className="pt-2">
        <div className="grid grid-cols-[1fr_auto_auto] gap-3 border-b border-border pb-2 text-xs text-muted">
          <span>Asset</span><span>Price</span><span className="w-16 text-right">24h</span>
        </div>
        {loading ? <Skeleton className="mt-2 h-60" /> : <div className="divide-y divide-border">{stocks.map((s) => <StockLine key={s.address} stock={s} />)}</div>}
      </CardContent>
    </Card>
  );
}

/** Where every round length is right now (same timing as the contract). */
function RoundsClock({ className }: { className?: string }) {
  const now = useNow(1_000) / 1000;
  return (
    <Card className={className}>
      <CardHeader><CardTitle>Rounds right now</CardTitle><span className="text-xs text-muted">Same timing on every stock</span></CardHeader>
      <CardContent className="grid grid-cols-2 gap-2 pt-3 sm:grid-cols-4">
        {[300, 900, 1800, 3600, 14400, 86400, 604800, 2592000].map((d) => {
          const c = roundCycle(Math.floor(now), d, ROUND_BETTING_WINDOW);
          const betting = c.phase === "betting";
          return (
            <Link key={d} href="/markets" className={cn("rounded-xl border p-3 transition-colors hover:border-accent/50", betting ? "border-accent/50 bg-accent-soft" : "border-border bg-surface-2/50")}>
              <div className="flex items-center justify-between">
                <span className="font-semibold">{label(d)}</span>
                <span className={cn("h-2 w-2 rounded-full", betting ? "animate-pulse bg-up" : "bg-muted/50")} />
              </div>
              <div className="mt-1 text-xs text-muted">
                {betting ? <>Betting open · starts in <span className="tabular text-text">{left(c.lockTime - now)}</span></>
                  : c.phase === "starting" ? "Starting…"
                  : <>Running · bets reopen in <span className="tabular text-text">{left(c.nextBettingOpensAt - now)}</span></>}
              </div>
            </Link>
          );
        })}
      </CardContent>
    </Card>
  );
}

function Activity() {
  const now = useNow(5_000);
  const q = useQuery({
    queryKey: ["rounds-recent"],
    queryFn: async () => (await (await fetch("/api/rounds/recent")).json()) as { items: RecentActivity[] },
    refetchInterval: 15_000,
    enabled: Boolean(publicEnv.rounds),
  });
  const items = q.data?.items ?? [];
  return (
    <Card>
      <CardHeader><CardTitle>Recent activity</CardTitle></CardHeader>
      <CardContent className="space-y-3 pt-3">
        {q.isLoading ? <Skeleton className="h-48" /> : items.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted">No bets yet — be the first.</p>
        ) : items.map((a, i) => (
          <Link key={i} href={`/stocks/${a.token}`} className="flex items-center gap-3">
            <div className="relative">
              <StockLogo src={a.iconUrl} symbol={a.symbol} size={28} />
              {a.kind === "bet" && (
                <span className={cn("absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full", a.side === "UP" ? "bg-up" : "bg-down")}>
                  {a.side === "UP" ? <ArrowUpRight className="h-3 w-3 text-white" /> : <ArrowDownRight className="h-3 w-3 text-white" />}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">
                {a.kind === "bet"
                  ? <>{a.targetBps ? (a.side === "UP" ? "YES" : "NO") : a.side} · {sym(a.symbol)} {label(a.duration)}</>
                  : <>{sym(a.symbol)} {label(a.duration)} settled</>}
              </div>
              <div className="truncate text-xs text-muted">{a.kind === "bet" ? a.account : a.outcome === "REFUND" || a.outcome === "INVALID" ? "Refunded" : `${a.outcome} won`}</div>
            </div>
            <div className="text-right">
              {a.amount && <div className={cn("tabular text-sm font-medium", a.side === "UP" ? "text-up" : "text-down")}>{fmtUsdc(a.amount)}</div>}
              <div className="text-xs text-muted">{ago(a.time, now)}</div>
            </div>
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}

function Network() {
  const client = usePublicClient();
  const block = useBlockNumber({ watch: true });
  const latency = useQuery({
    queryKey: ["rpc-latency"],
    queryFn: async () => {
      const t = performance.now();
      await client!.getChainId();
      return Math.round(performance.now() - t);
    },
    enabled: Boolean(client),
    refetchInterval: 15_000,
  });
  const ok = block.data !== undefined;
  return (
    <Card>
      <CardHeader><CardTitle>Network</CardTitle></CardHeader>
      <CardContent className="space-y-3 pt-3 text-sm">
        <div className={cn("flex items-center gap-1.5 text-xs", ok ? "text-up" : "text-muted")}>
          <CheckCircle2 className="h-3.5 w-3.5" /> {ok ? "All systems operational" : "Connecting…"}
        </div>
        <div className="flex justify-between"><span className="text-muted">Network</span><span>{appChain.name}</span></div>
        <div className="flex justify-between"><span className="text-muted">Block height</span><span className="tabular">{block.data?.toLocaleString() ?? "…"}</span></div>
        <div className="flex justify-between"><span className="text-muted">Latency</span><span className="tabular">{latency.data !== undefined ? `${latency.data} ms` : "…"}</span></div>
      </CardContent>
    </Card>
  );
}
