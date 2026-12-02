"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { Button } from "@/components/ui/button";

/** Compact wallet button in the app's own style (RainbowKit still handles the connect/account dialogs). */
export function WalletButton({ size = "md" }: { size?: "sm" | "md" }) {
  return (
    <ConnectButton.Custom>
      {({ account, chain, openConnectModal, openAccountModal, openChainModal, mounted }) => {
        if (!mounted) return <Button size={size} disabled className="opacity-0">Connect wallet</Button>;
        if (!account || !chain) return <Button size={size} onClick={openConnectModal}>Connect wallet</Button>;
        if (chain.unsupported) return <Button size={size} variant="down" onClick={openChainModal}>Switch network</Button>;
        return (
          <Button size={size} variant="outline" onClick={openAccountModal} className="gap-2">
            <span className="h-2 w-2 rounded-full bg-up" />
            {account.displayName}
          </Button>
        );
      }}
    </ConnectButton.Custom>
  );
}
