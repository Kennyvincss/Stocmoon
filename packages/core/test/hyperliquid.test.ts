import { describe, expect, it, vi } from "vitest";
import { hyperliquidQuotes } from "../src/hyperliquid";

const body = [
  {
    universe: [
      { name: "xyz:NVDA" },
      { name: "xyz:TSLA", isDelisted: true },
      { name: "xyz:AAPL" },
      { name: "xyz:SNDK" },
    ],
  },
  [
    { markPx: "149.46", midPx: "149.45", oraclePx: "149.5", dayNtlVlm: "137900000" },
    { markPx: "407.03", midPx: "407.0" },
    { markPx: "358.01", midPx: null }, // empty book
    { markPx: "90.834", midPx: "90.83", dayNtlVlm: "76400000" },
  ],
];

describe("hyperliquidQuotes", () => {
  it("returns live, listed markets only and asks for the xyz venue", async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ type: "metaAndAssetCtxs", dex: "xyz" });
      return new Response(JSON.stringify(body));
    });
    const q = await hyperliquidQuotes(["NVDA", "TSLA", "AAPL", "SNDK", "MSFT"], { fetchImpl: fetchImpl as never });
    expect(Object.keys(q).sort()).toEqual(["NVDA", "SNDK"]); // TSLA delisted, AAPL no book, MSFT not listed
    expect(q.NVDA).toMatchObject({ coin: "xyz:NVDA", markPx: 149.46, midPx: 149.45, oraclePx: 149.5, dayVolumeUsd: 137_900_000 });
    expect(q.SNDK!.markPx).toBeCloseTo(90.834);
  });

  it("throws on HTTP errors so the caller keeps the last price", async () => {
    const fetchImpl = vi.fn(async () => new Response("busy", { status: 429 }));
    await expect(hyperliquidQuotes(["NVDA"], { fetchImpl: fetchImpl as never })).rejects.toThrow(/429/);
  });
});
