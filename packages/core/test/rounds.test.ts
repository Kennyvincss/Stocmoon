import { describe, expect, it } from "vitest";
import { bettingLockTime, payoutMultiplier, roundCycle, roundIdOf, roundPayout, roundPhase, targetLabel, targetPrice } from "../src/rounds";

describe("rounds helpers", () => {
  it("matches the contract's round id encoding", () => {
    // cast keccak $(cast abi-encode "f(address,uint32,uint64,int16)" 0x00000000000000000000000000000000A11cE001 300 1800000300 <target>)
    const a = "0x00000000000000000000000000000000A11cE001" as const;
    expect(roundIdOf(a, 300, 1_800_000_300n)).toBe(0x0dbe6af910704b425f2607b03522eb02af42aa68295093159a14da1c83dfe447n);
    expect(roundIdOf(a, 300, 1_800_000_300n, 100)).toBe(0x42cd0bb69a507dc69d97ea5cf2a8c7f3d830e23dc9d27808a45ea584fa082dcdn);
    expect(roundIdOf(a, 300, 1_800_000_300n, -200)).toBe(0xcb49c59ed215bbd3e1b932deb8553be40cd23c24fae1ac3986c2b8f8f0c7fee2n);
  });

  it("follows the betting-window cycle like the contract", () => {
    // 5m rounds with a 180s window: 480s cycles; betting for the round starting at T+180 is open from T to T+170
    const T = 480 * 4_000_000;
    expect(bettingLockTime(T, 300)).toBe(T + 180);
    expect(bettingLockTime(T + 169, 300)).toBe(T + 180);
    expect(bettingLockTime(T + 170, 300)).toBe(0); // inside the 10s cutoff
    expect(roundCycle(T + 175, 300).phase).toBe("starting");
    expect(roundCycle(T + 181, 300)).toMatchObject({ phase: "live", lockTime: T + 180, closeTime: T + 480, nextBettingOpensAt: T + 480 });
    expect(bettingLockTime(T + 300, 300)).toBe(0); // no bets while the round runs
    expect(bettingLockTime(T + 480, 300)).toBe(T + 660); // next window
    expect(bettingLockTime(360 * 5_000_000, 300, 10, 60)).toBe(360 * 5_000_000 + 60); // any window size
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

  it("labels and prices targets", () => {
    expect(targetLabel(0)).toBe("");
    expect(targetLabel(100)).toBe("+1%");
    expect(targetLabel(-50)).toBe("−0.5%");
    expect(targetPrice(150, 100)).toBeCloseTo(151.5);
    expect(targetPrice(150, -200)).toBeCloseTo(147);
  });
});
