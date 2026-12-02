"use client";

import { useReadContract, useReadContracts } from "wagmi";
import type { Address } from "viem";
import { ROUNDS_LEGACY_ADDRESSES, stocMoonRoundsAbi } from "@stocmoon/core";
import { publicEnv } from "@/lib/public-env";
import { fmtUsdc } from "@/lib/format";
import { useTx } from "@/hooks/useTx";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { TxStatusLine } from "@/components/common";

/** Winnings and refunds still claimable from earlier rounds contracts (they take no new bets). */
export function LegacyRoundClaims({ address }: { address: Address }) {
  const legacy = ROUNDS_LEGACY_ADDRESSES[publicEnv.chainId] ?? [];
  if (!legacy.length) return null;
  return <>{legacy.map((c) => <LegacyContractClaims key={c} contract={c} user={address} />)}</>;
}

function LegacyContractClaims({ contract, user }: { contract: Address; user: Address }) {
  const tx = useTx();
  const list = useReadContract({ address: contract, abi: stocMoonRoundsAbi, functionName: "getRounds", args: [0n, 500n], query: { refetchInterval: 30_000 } });
  const ids = ((list.data as readonly [readonly bigint[], unknown] | undefined)?.[0] ?? []) as readonly bigint[];
  const claim = useReadContracts({
    contracts: ids.map((id) => ({ address: contract, abi: stocMoonRoundsAbi, functionName: "claimable", args: [id, user] }) as const),
    query: { enabled: ids.length > 0, refetchInterval: 30_000 },
  });
  const due = ids.map((id, i) => ({ id, amount: (claim.data?.[i]?.result as bigint | undefined) ?? 0n })).filter((x) => x.amount > 0n);
  const total = due.reduce((s, x) => s + x.amount, 0n);
  if (total === 0n && tx.status !== "success") return null;
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm">
          <div className="font-medium">Claimable from the previous rounds contract</div>
          <div className="text-xs text-muted">Rounds placed before the betting-window update. Your funds stay claimable there.</div>
        </div>
        {total > 0n && (
          <Button disabled={tx.busy} onClick={() => tx.send({ address: contract, abi: stocMoonRoundsAbi, functionName: "claim", args: [due.map((x) => x.id)] })}>
            Claim {fmtUsdc(total)}
          </Button>
        )}
        <TxStatusLine tx={tx} labels={{ success: "Claimed." }} />
      </CardContent>
    </Card>
  );
}
