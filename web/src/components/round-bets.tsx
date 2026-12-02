"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useReadContracts } from "wagmi";
import { DURATION_LABELS, roundSideLabels, stocMoonRoundsAbi, targetLabel } from "@stocmoon/core";
import type { UserRoundBet } from "@/lib/server/rounds";
import { publicEnv } from "@/lib/public-env";
import { fmtDateTime, fmtUsdc } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useTx } from "@/hooks/useTx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StockLogo, TxStatusLine } from "@/components/common";

/** The wallet's round bets with results, and one transaction to claim everything claimable. */
export function RoundBets({ address }: { address: `0x${string}` }) {
  const q = useQuery({
    queryKey: ["round-bets", address.toLowerCase()],
    queryFn: async () => (await (await fetch(`/api/rounds/bets/${address}`)).json()) as { available: boolean; bets: UserRoundBet[] },
    refetchInterval: 15_000,
    enabled: Boolean(publicEnv.rounds),
  });
  const bets = q.data?.bets ?? [];
  // the indexer can lag a few seconds: the claimable amounts come straight from the contract
  const finals = bets.filter((b) => b.outcome !== "NONE" && !b.claimed);
  const onchain = useReadContracts({
    contracts: publicEnv.rounds ? finals.map((b) => ({ address: publicEnv.rounds!, abi: stocMoonRoundsAbi, functionName: "claimable", args: [BigInt(b.roundId), address] }) as const) : [],
    query: { enabled: finals.length > 0, refetchInterval: 15_000 },
  });
  const claimable = finals.map((b, i) => ({ b, amount: (onchain.data?.[i]?.result as bigint | undefined) ?? 0n })).filter((x) => x.amount > 0n);
  const total = claimable.reduce((s, x) => s + x.amount, 0n);
  const tx = useTx();
  if (!publicEnv.rounds || (!q.isLoading && bets.length === 0)) return null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle>Your round bets</CardTitle>
        {total > 0n && (
          <Button disabled={tx.busy} onClick={() =>
            tx.send({ address: publicEnv.rounds!, abi: stocMoonRoundsAbi, functionName: "claim", args: [claimable.map((x) => BigInt(x.b.roundId))] })}>
            Claim all {fmtUsdc(total)}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        <TxStatusLine tx={tx} labels={{ success: "Claimed." }} />
        {q.data && !q.data.available && <p className="text-sm text-muted">Bet history isn&apos;t available right now; you can still claim from each stock page.</p>}
        <div className="divide-y divide-border">
          {bets.map((b) => {
            const stake = BigInt(b.up) + BigInt(b.down);
            const side = BigInt(b.up) >= BigInt(b.down) ? "UP" : "DOWN";
            const names = roundSideLabels(b.targetBps);
            const payout = b.payout ? BigInt(b.payout) : null;
            const status = b.outcome === "NONE" ? "Open" : b.outcome === "REFUND" || b.outcome === "INVALID" ? "Refund" : b.outcome === side ? "Won" : "Lost";
            return (
              <div key={b.roundId} className="flex items-center gap-3 py-2 text-sm">
                <StockLogo src={b.iconUrl} symbol={b.symbol ?? "?"} size={28} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {b.token ? <Link className="hover:underline" href={`/stocks/${b.token}`}>{(b.symbol ?? "?").replace(/c$/, "")}</Link> : "?"}{" "}
                    <span className="text-muted">{DURATION_LABELS[b.duration] ?? `${b.duration}s`}</span>{" "}
                    {b.targetBps ? <span className="text-muted">{targetLabel(b.targetBps)} </span> : null}
                    <span className={side === "UP" ? "text-up" : "text-down"}>{side === "UP" ? names.up : names.down}</span>
                  </div>
                  <div className="text-xs text-muted">{fmtDateTime(b.lockTime)} → {fmtDateTime(b.closeTime)}</div>
                </div>
                <div className="text-right">
                  <div className="tabular">{fmtUsdc(stake)}</div>
                  <div className={cn("text-xs", status === "Won" ? "text-up" : status === "Lost" ? "text-down" : "text-muted")}>
                    {status}{payout !== null && status !== "Lost" ? ` · ${fmtUsdc(payout)}` : ""}{b.claimed ? " · claimed" : ""}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
