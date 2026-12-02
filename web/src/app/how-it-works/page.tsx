import type { Metadata } from "next";

export const metadata: Metadata = { title: "How it works" };

const sections = [
  {
    h: "What you're betting on",
    p: [
      "Pick a stock and a round length — 5 minutes, 15 minutes, 30 minutes, 1 hour, 4 hours, 24 hours, 7 days or 30 days. Bet UP or DOWN on its price, or switch to Big move and bet YES or NO on whether it moves at least ±0.5%, ±1% or ±2% from the start price.",
      "All bets go into two pools. When the round ends, the winning side shares the losing pool in proportion to each stake, minus a 3% fee taken from the losing pool only — so a winner never gets back less than they bet.",
      "Ties, rounds where nobody took the other side, and rounds that can't be settled refund every stake in full. This is not leverage: the most you can lose is what you bet.",
    ],
  },
  {
    h: "When you can bet",
    p: [
      "Each round takes bets during the 3 minutes before it starts — the countdown shows \u201cNext round starting in …\u201d. Betting closes a few seconds before the start so every bet is confirmed in time.",
      "While a round runs, nobody can bet on it. As soon as it ends, the next round's 3-minute window opens. Rounds run 24/7, including nights and weekends.",
    ],
  },
  {
    h: "Where prices come from",
    p: [
      "Stocks and their contract addresses come from the public Base Tokenized Stocks API (Coinbase-issued tokens). Assets are identified by contract address, never by ticker.",
      "Rounds settle on the stock's 24/7 market price × the token's multiplier, recorded onchain. The start price is the price at the moment the round starts — after betting has closed — and the end price is the price when it ends.",
    ],
  },
  {
    h: "How settlement works",
    p: [
      "When a round ends, it is settled onchain: the contract checks that the start and end prices are the ones recorded at those exact moments, then the winning side can claim. Settlement normally happens within seconds, and anyone can trigger it.",
      "A round's rules — fee and timing — are fixed when its first bet is placed; nobody can change them afterwards. If a valid price can't be proven within a day, the round is voided and everyone is refunded. Claims are never paused.",
    ],
  },
  {
    h: "Stock Battles & earnings",
    p: [
      "Battles compare two stocks' percentage returns, (end − start) / start, over the same window, using the same settlement rules for both stocks.",
      "Earnings markets are resolved against the public source written into the market's rules (e.g. the company's earnings release or SEC filing), with a dispute window before finalization. StocMoon never publishes its own estimates.",
    ],
  },
];

export default function HowItWorks() {
  return (
    <article className="mx-auto max-w-3xl space-y-10">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">How StocMoon works</h1>
        <p className="mt-2 text-muted">Everything that decides who gets paid is onchain and fixed before you enter a market.</p>
      </header>
      {sections.map((s) => (
        <section key={s.h} className="space-y-3">
          <h2 className="text-lg font-semibold">{s.h}</h2>
          {s.p.map((t) => <p key={t} className="leading-relaxed text-muted">{t}</p>)}
        </section>
      ))}
    </article>
  );
}
