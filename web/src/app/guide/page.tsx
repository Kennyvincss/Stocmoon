import type { Metadata } from "next";
import { GuideSteps } from "./steps";

export const metadata: Metadata = { title: "Getting started" };

export default function GuidePage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6">
      <header>
        <div className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Getting started</div>
        <h1 className="mt-2 text-3xl font-medium tracking-[-0.03em] text-[var(--headline)] md:text-4xl">Place your first bet in <span className="text-gradient">two minutes</span></h1>
        <p className="mt-2 text-muted">
          StocMoon runs on Base Sepolia, so everything is free: you only need test ETH for transaction fees and test USDC to
          bet with. Both come from free faucets.
        </p>
      </header>
      <GuideSteps />
    </article>
  );
}
