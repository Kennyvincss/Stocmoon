import { describe, expect, it } from "vitest";
import { bettingLockTime, liveLockTime, payoutMultiplier, roundIdOf, roundPayout, roundPhase } from "../src/rounds";

describe("rounds helpers", () => {
  it("matches the contract's round id encoding", () => {
    // cast keccak $(cast abi-encode "f(address,uint32,uint64)" 0x00000000000000000000000000000000A11cE001 300 1800000300)
    const id = roundIdOf("0x00000000000000000000000000000000A11cE001", 300, 1_800_000_300n);
    expect(id).toBe(0x2a3685a92bc8b27c205553cc79099c03ec57c7fe34b14ce341fdf6d025d6aa9fn);
  });

  it("finds the betting and live rounds on the grid", () => {
    expect(bettingLockTime(1_800_000_000, 300)).toBe(1_800_000_300);
    expect(bettingLockTime(1_800_000_295, 300)).toBe(0); // inside the 10s cutoff
    expect(liveLockTime(1_800_000_299, 300)).toBe(1_800_000_000);
    expect(roundPhase({ lockTime: 1000, closeTime: 1300, outcome: "NONE" }, 980)).toBe("betting");
    expect(roundPhase({ lockTime: 1000, closeTime: 1300, outcome: "NONE" }, 1100)).toBe("live");
    expect(roundPhase({ lockTime: 1000, closeTime: 1300, outcome: "NONE" }, 1301)).toBe("settling");
    expect(roundPhase({ lockTime: 1000, closeTime: 1300, outcome: "UP" }, 1301)).toBe("final");
  });

  it("computes multipliers and payouts like the contract", () => {
    // UP 40, DOWN 60, 3% fee on the losing 60 = 1.8 -> UP pays 1 + 58.2/40 = 2.455
    expect(payoutMultiplier("UP", 40_000_000n, 60_000_000n, 300)).toBeCloseTo(2.455, 3);
    expect(payoutMultiplier("DOWN", 40_000_000n, 0n, 300)).toBeNull();
    expect(roundPayout("UP", 30_000_000n, 0n, 40_000_000n, 60_000_000n, 1_800_000n)).toBe(73_650_000n);
    expect(roundPayout("UP", 0n, 60_000_000n, 40_000_000n, 60_000_000n, 1_800_000n)).toBe(0n);
    expect(roundPayout("REFUND", 5n, 7n, 0n, 0n, 0n)).toBe(12n);
  });
});
