"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { ArrowRight, Moon, Sparkles, Sun } from "lucide-react";
import { useAccount, useReadContract } from "wagmi";
import { erc20Abi } from "viem";
import { motion } from "framer-motion";
import { Logo } from "@/components/logo";
import { useTheme } from "@/components/providers";
import { HELP_NAV, MOBILE_NAV, NAV, isActive } from "./nav";
import { MarketTicker } from "./market-ticker";
import { cn } from "@/lib/utils";
import { contractsConfigured, publicEnv } from "@/lib/public-env";
import { fmtUsdc } from "@/lib/format";
import { usePortfolio } from "@/lib/api";
import { useQuery } from "@tanstack/react-query";
import type { UserRoundBet } from "@/lib/server/rounds";

function PortfolioShortcut() {
  const { address } = useAccount();
  const bal = useReadContract({
    address: publicEnv.usdc, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined,
    query: { enabled: Boolean(address && publicEnv.usdc), refetchInterval: 15_000 },
  });
  const p = usePortfolio(address);
  // round bets (shared cache with the rounds panel and the portfolio list)
  const rb = useQuery({
    queryKey: ["round-bets", address?.toLowerCase()],
    queryFn: async () => (await (await fetch(`/api/rounds/bets/${address}`)).json()) as { bets: UserRoundBet[] },
    enabled: Boolean(address && publicEnv.rounds),
    refetchInterval: 15_000,
  });
  if (!address) {
    return <p className="px-1 text-xs leading-relaxed text-muted">Connect a wallet to see your balance and positions.</p>;
  }
  const bets = rb.data?.bets ?? [];
  const open = (p.data?.positions.filter((x) => x.bucket === "open").length ?? 0) + bets.filter((b) => b.outcome === "NONE").length;
  const claim = (p.data?.positions.filter((x) => x.bucket === "claimable").length ?? 0)
    + bets.filter((b) => !b.claimed && b.payout !== null && BigInt(b.payout) > 0n).length;
  return (
    <Link href="/portfolio" className="panel block space-y-2 rounded-xl p-3 text-sm transition-colors hover:border-accent/50">
      <div className="text-xs text-muted">Available</div>
      <div className="tabular font-semibold">{bal.data !== undefined ? fmtUsdc(bal.data) : "…"}</div>
      <div className="flex gap-3 text-xs text-muted">
        <span>{open} open</span>
        <span className={cn(claim > 0 && "font-medium text-up")}>{claim} claimable</span>
      </div>
    </Link>
  );
}

function NavLink({ href, label, Icon, active }: { href: string; label: string; Icon: React.ComponentType<{ className?: string }>; active: boolean }) {
  return (
    <Link href={href}
      className={cn("relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-muted transition-colors hover:text-text",
        active && "text-text")}>
      {active && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-xl bg-accent-soft ring-1 ring-accent/25" transition={{ type: "spring", duration: 0.35 }} />}
      <Icon className={cn("relative h-4 w-4", active && "text-accent")} />
      <span className="relative">{label}</span>
    </Link>
  );
}

function GuideCard() {
  return (
    <div className="panel space-y-2 rounded-xl p-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">New here?</span>
        <span className="rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-fg">Guide</span>
      </div>
      <p className="text-xs leading-relaxed text-muted">Get free test ETH and USDC, then place your first bet in two minutes.</p>
      <Link href="/guide" className="flex h-8 items-center justify-center rounded-lg border border-border bg-surface-2 text-xs font-medium hover:border-accent/50">
        Open the guide
      </Link>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { theme, toggle } = useTheme();
  return (
    <div className="min-h-dvh">
      {/* desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-60 flex-col border-r border-border bg-surface/60 px-4 py-5 backdrop-blur-xl lg:flex">
        <Link href="/" className="px-2"><Logo /></Link>
        <div className="mt-8 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted/80">Overview</div>
        <nav className="mt-2 flex flex-col gap-1">
          {NAV.map(({ href, label, icon }) => <NavLink key={href} href={href} label={label} Icon={icon} active={isActive(pathname, href)} />)}
        </nav>
        <div className="mt-6 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted/80">Help</div>
        <nav className="mt-2 flex flex-col gap-1">
          {HELP_NAV.map(({ href, label, icon }) => <NavLink key={href} href={href} label={label} Icon={icon} active={isActive(pathname, href)} />)}
        </nav>
        <div className="mt-auto space-y-3">
          <GuideCard />
          <PortfolioShortcut />
          <div className="flex flex-wrap gap-x-3 gap-y-1 px-1 text-xs text-muted">
            <Link href="/legal/terms" className="hover:text-text">Terms</Link>
            <Link href="/legal/risk" className="hover:text-text">Risk</Link>
            <Link href="/legal/privacy" className="hover:text-text">Privacy</Link>
          </div>
        </div>
      </aside>

      <div className="lg:pl-60">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-border bg-bg/70 px-4 backdrop-blur-xl md:px-8">
          <Link href="/" className="lg:hidden"><Logo withText={false} /></Link>
          <Link href="/markets" className="group hidden items-center gap-2 text-sm text-muted hover:text-text md:flex">
            <span className="inline-flex items-center gap-1 rounded-lg bg-accent px-2 py-0.5 text-xs font-semibold text-accent-fg">
              <Sparkles className="h-3 w-3" /> Now live
            </span>
            Rounds on every stock, 24/7
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
          <div className="flex items-center gap-2">
            <Link href="/guide" className="hidden rounded-xl border border-border px-3 py-1.5 text-sm font-medium text-muted hover:text-text sm:block">
              Get test funds
            </Link>
            <button onClick={toggle} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-text" aria-label="Toggle theme">
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <ConnectButton chainStatus="icon" accountStatus={{ smallScreen: "avatar", largeScreen: "full" }} showBalance={false} />
          </div>
        </header>

        {contractsConfigured && <MarketTicker />}

        <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-6 md:px-8 lg:pb-16">{children}</main>

        <footer className="mx-auto max-w-6xl px-4 pb-28 text-xs leading-relaxed text-muted md:px-8 lg:pb-10">
          StocMoon is an independent project and is not affiliated with or endorsed by Base, Coinbase, Moon, Chainlink or any
          stock issuer. Prediction rounds are risky: you can lose the full amount you bet. Not available to US persons or
          restricted jurisdictions.
        </footer>
      </div>

      {/* mobile bottom nav */}
      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 border-t border-border bg-surface/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden">
        {MOBILE_NAV.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href}
            className={cn("flex flex-col items-center gap-1 py-2.5 text-[10px] font-medium text-muted", isActive(pathname, href) && "text-accent")}>
            <Icon className="h-5 w-5" />
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
