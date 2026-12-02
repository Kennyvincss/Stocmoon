"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { erc20Abi, formatEther } from "viem";
import { CheckCircle2, Circle, Copy, ExternalLink } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { publicEnv } from "@/lib/public-env";
import { appChain } from "@/lib/wagmi";
import { fmtUsdc } from "@/lib/format";
import { cn } from "@/lib/utils";

const ETH_FAUCETS = [
  { name: "Coinbase Developer Platform", href: "https://portal.cdp.coinbase.com/onchain-tools/faucet", note: "Sign in with a free Coinbase account" },
  { name: "Alchemy", href: "https://www.alchemy.com/faucets/base-sepolia", note: "Free Alchemy account" },
  { name: "QuickNode", href: "https://faucet.quicknode.com/base/sepolia", note: "" },
  { name: "Chainstack", href: "https://faucet.chainstack.com/", note: "" },
];
const MORE_FAUCETS = "https://docs.base.org/get-started/get-funds";

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
      {children} <ExternalLink className="h-3 w-3" />
    </a>
  );
}

function Step({ n, done, title, children }: { n: number; done?: boolean; title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="flex gap-4">
        <div className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-semibold",
          done ? "bg-up-soft text-up" : "bg-accent-soft text-accent")}>
          {done ? <CheckCircle2 className="h-5 w-5" /> : n}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <h2 className="font-semibold">{title}</h2>
          <div className="space-y-2 text-sm leading-relaxed text-muted">{children}</div>
        </div>
      </CardContent>
    </Card>
  );
}

export function GuideSteps() {
  const { address, isConnected, chainId } = useAccount();
  const [copied, setCopied] = useState(false);
  const eth = useBalance({ address, chainId: appChain.id, query: { enabled: Boolean(address), refetchInterval: 10_000 } });
  const usdc = useReadContract({
    address: publicEnv.usdc, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, chainId: appChain.id,
    query: { enabled: Boolean(address && publicEnv.usdc), refetchInterval: 10_000 },
  });
  const hasEth = (eth.data?.value ?? 0n) > 0n;
  const hasUsdc = ((usdc.data as bigint | undefined) ?? 0n) >= 1_000_000n;
  const onChain = isConnected && chainId === appChain.id;

  return (
    <div className="space-y-4">
      <Step n={1} done={isConnected} title="Connect a wallet">
        <p>
          Use MetaMask, Coinbase Wallet or any wallet that supports Base. No wallet yet? Install{" "}
          <Ext href="https://metamask.io/download/">MetaMask</Ext> or <Ext href="https://www.coinbase.com/wallet">Coinbase Wallet</Ext>,
          create an account, then connect it here.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <ConnectButton chainStatus="icon" showBalance={false} />
          {address && (
            <button onClick={() => { navigator.clipboard?.writeText(address); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-text hover:border-accent/50">
              <Copy className="h-3.5 w-3.5" /> {copied ? "Copied" : "Copy your address"}
            </button>
          )}
        </div>
      </Step>

      <Step n={2} done={onChain} title={`Switch to the ${appChain.name} network`}>
        <p>When you connect, your wallet asks to add and switch to {appChain.name} — approve it. To add it by hand, use these details:</p>
        <div className="grid gap-1 rounded-xl bg-surface-2 p-3 font-mono text-xs text-text sm:grid-cols-2">
          <span>Network: {appChain.name}</span>
          <span>Chain ID: {appChain.id}</span>
          <span>RPC: https://sepolia.base.org</span>
          <span>Currency: ETH</span>
          <span className="sm:col-span-2">Explorer: https://sepolia.basescan.org</span>
        </div>
      </Step>

      <Step n={3} done={hasEth} title="Get free test ETH (for transaction fees)">
        <p>Paste your wallet address into one of these faucets and choose <b className="text-text">Base Sepolia</b>. A tiny amount (0.01 ETH) covers hundreds of bets.</p>
        <ul className="space-y-1.5">
          {ETH_FAUCETS.map((f) => (
            <li key={f.href} className="flex flex-wrap items-center gap-x-2"><Ext href={f.href}>{f.name}</Ext>{f.note && <span className="text-xs">— {f.note}</span>}</li>
          ))}
        </ul>
        <p className="text-xs">Some faucets have daily limits or ask for a small mainnet balance; if one refuses, try another. Full list: <Ext href={MORE_FAUCETS}>Base docs</Ext>.</p>
        {address && <p className="text-xs">Your balance: <b className="tabular text-text">{eth.data ? `${Number(formatEther(eth.data.value)).toFixed(4)} ETH` : "…"}</b></p>}
      </Step>

      <Step n={4} done={hasUsdc} title="Get free test USDC (to bet with)">
        <p>
          Open the <Ext href="https://faucet.circle.com">Circle faucet</Ext>, choose <b className="text-text">USDC</b> and{" "}
          <b className="text-text">Base Sepolia</b>, paste your address and request. You can request again after a while for more.
        </p>
        {address && <p className="text-xs">Your balance: <b className="tabular text-text">{usdc.data !== undefined ? fmtUsdc(usdc.data as bigint) : "…"}</b> (minimum bet 1 USDC)</p>}
      </Step>

      <Step n={5} title="Place your first bet">
        <ol className="list-decimal space-y-1 pl-4">
          <li>Open <Link href="/markets" className="font-medium text-accent hover:underline">Markets</Link> and pick a stock.</li>
          <li>Choose <b className="text-text">UP / DOWN</b> or <b className="text-text">Big move</b>, and a round length (5m to 30D).</li>
          <li>When it says <b className="text-text">“Next round starting in …”</b>, the 3-minute betting window is open.</li>
          <li>Enter an amount and click <b className="text-text">Approve &amp; bet</b>. The first time, your wallet asks twice (allow USDC, then the bet) — after that, once.</li>
          <li>The first time you trade you also confirm eligibility with a free signature.</li>
        </ol>
      </Step>

      <Step n={6} title="Watch it and claim">
        <p>
          Your bet appears under <b className="text-text">Your positions</b> on the stock page. Once the round starts you see the start
          price and whether you&apos;re winning. When it ends it settles automatically within seconds — if you won, press{" "}
          <b className="text-text">Claim</b> there or in your <Link href="/portfolio" className="font-medium text-accent hover:underline">Portfolio</Link>.
        </p>
      </Step>
    </div>
  );
}
