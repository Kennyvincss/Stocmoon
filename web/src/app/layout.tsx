import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import "@fontsource-variable/inter";
import "./globals.css";
import { Providers } from "@/components/providers";
import { AppShell } from "@/components/shell/app-shell";
import { publicEnv } from "@/lib/public-env";

export const metadata: Metadata = {
  metadataBase: new URL(publicEnv.appUrl),
  title: { default: "StocMoon — programmable stock markets on Base", template: "%s · StocMoon" },
  description: "Predict whether tokenized stocks go UP or DOWN in 5-minute to 30-day rounds, 24/7. USDC-settled on Base.",
  openGraph: { title: "StocMoon", description: "Programmable stock markets on Base", images: ["/api/og/market/0"] },
};

export const viewport: Viewport = {
  themeColor: [{ media: "(prefers-color-scheme: dark)", color: "#0b0a17" }, { media: "(prefers-color-scheme: light)", color: "#f7f6fd" }],
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`dark ${GeistMono.variable}`} suppressHydrationWarning>
      <body className="font-sans">
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
