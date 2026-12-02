import type { Metadata } from "next";
import { LegalPage } from "../legal-page";

export const metadata: Metadata = { title: "Risk Disclosure" };

export default function Risk() {
  return (
    <LegalPage title="Risk Disclosure" updated="24 Nov 2026">
      <h2>Loss of funds</h2>
      <p>If your side of a round loses, you lose your stake. Payouts depend on how much other people bet and are only final once the round starts.</p>
      <h2>Settlement prices are not exchange prices</h2>
      <p>Rounds settle on the stock&apos;s 24/7 market price (× the token&apos;s multiplier) recorded onchain. Outside US exchange hours this price can differ from the last exchange price and can move sharply when trading is thin.</p>
      <h2>Stale or unavailable data</h2>
      <p>If a valid price can&apos;t be proven for a round&apos;s start or end, the round is voided and every stake is refunded — after a delay of up to a day.</p>
      <h2>Older AMM markets</h2>
      <p>Markets created before rounds launched use an automated market maker: liquidity providers take the opposite side of traders and can lose value, and early exits may return less than you paid.</p>
      <h2>Smart contracts</h2>
      <p>The contracts are tested but unaudited. Bugs could lead to loss of funds. Administrative roles (guardian, resolver, config) exist and are described on the How it works page.</p>
      <h2>Event markets</h2>
      <p>Earnings markets depend on a human resolver and a dispute window. Resolution can be wrong or delayed.</p>
      <h2>Regulatory</h2>
      <p>Prediction markets and tokenized securities are regulated differently across jurisdictions. Access may be restricted or withdrawn at any time.</p>
    </LegalPage>
  );
}
