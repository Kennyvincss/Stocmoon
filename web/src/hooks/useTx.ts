"use client";

import { useCallback, useState } from "react";
import { useConfig } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { BaseError, ContractFunctionRevertedError, type Abi, type Hash } from "viem";
import { useQueryClient } from "@tanstack/react-query";

export type TxStatus = "idle" | "simulating" | "signing" | "pending" | "success" | "error";

export interface TxState {
  status: TxStatus;
  hash?: Hash;
  error?: string;
}

/** Plain-language explanations for contract errors users can run into. */
const FRIENDLY: Record<string, string> = {
  BettingClosed: "Too late: betting for this round closed before your bet could be confirmed. Nothing was taken — try the next round.",
  BettingNotOpen: "Betting for that round hasn't opened yet. Wait for its betting window.",
  NotTradable: "The live price isn't updating right now, so the contract isn't accepting bets. Try again in a minute.",
  BetTooSmall: "The amount is below the minimum bet.",
  BetTooLarge: "The amount is above the maximum bet.",
  NotEligible: "This wallet hasn't confirmed eligibility yet.",
  Paused: "Betting is paused right now.",
  ERC20InsufficientAllowance: "USDC isn't approved for this amount yet — approve and try again.",
  ERC20InsufficientBalance: "Not enough USDC in this wallet.",
};

function describe(e: unknown): string {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (revert?.data?.errorName) return FRIENDLY[revert.data.errorName] ?? `Reverted: ${revert.data.errorName}`;
    if (/User rejected|denied/i.test(e.shortMessage)) return "Transaction rejected in wallet";
    if (/not been authorized by the user/i.test(e.message)) {
      return "Your wallet hasn't connected this account to StocMoon (did you switch accounts?). Disconnect and reconnect your wallet with the account you want to use.";
    }
    return e.shortMessage;
  }
  return (e as Error)?.message ?? "Unknown error";
}

/**
 * Simulate -> sign -> wait for receipt. Success is reported ONLY after the receipt confirms `status: success`.
 */
export function useTx() {
  const config = useConfig();
  const qc = useQueryClient();
  const [state, setState] = useState<TxState>({ status: "idle" });

  const send = useCallback(
    async (req: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[] }) => {
      try {
        setState({ status: "simulating" });
        const sim = await simulateContract(config, req as never);
        setState({ status: "signing" });
        const hash = await writeContract(config, sim.request as never);
        setState({ status: "pending", hash });
        const receipt = await waitForTransactionReceipt(config, { hash, confirmations: 1 });
        if (receipt.status !== "success") {
          setState({ status: "error", hash, error: "Transaction reverted onchain" });
          return null;
        }
        setState({ status: "success", hash });
        await qc.invalidateQueries();
        return receipt;
      } catch (e) {
        setState((s) => ({ status: "error", hash: s.hash, error: describe(e) }));
        return null;
      }
    },
    [config, qc],
  );

  const reset = useCallback(() => setState({ status: "idle" }), []);
  return { ...state, send, reset, busy: ["simulating", "signing", "pending"].includes(state.status) };
}
