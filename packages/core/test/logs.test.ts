import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicClient } from "viem";
import { getContractLogs, getContractLogsRange } from "../src/logs";

const ADDR = "0x2E53000000000000000000000000000000000653" as const;
const row = (block: number, logIndex: number) => ({
  address: ADDR.toLowerCase(),
  topics: ["0x" + "11".repeat(32), null],
  data: "0x",
  blockNumber: String(block),
  transactionHash: "0x" + block.toString(16).padStart(64, "0"),
  transactionIndex: "0x0",
  logIndex: "0x" + logIndex.toString(16),
  timeStamp: "0x5f5e100",
});
const ok = (result: unknown) => new Response(JSON.stringify({ status: "1", message: "OK", result }));

const noRpc = { getLogs: vi.fn(async () => { throw new Error("rpc should not be used"); }) } as unknown as PublicClient;

afterEach(() => vi.unstubAllGlobals());

describe("contract logs", () => {
  it("reads from the explorer and drops null topics", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok([row(10, 1), row(10, 0)])));
    const logs = await getContractLogs({ client: noRpc, chainId: 84532, address: ADDR, fromBlock: 1n, toBlock: 100n, logsApi: "https://explorer-a.test/api" });
    expect(logs.map((l) => l.logIndex)).toEqual([0, 1]);
    expect(logs[0]!.topics).toHaveLength(1);
    expect(logs[0]!.timestamp).toBe(100_000_000);
  });

  it("falls back to Etherscan when the first explorer fails, then skips the failed one", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: URL) => {
      calls.push(u.host);
      if (u.host === "explorer-b.test") throw new Error("timeout");
      expect(u.searchParams.get("chainid")).toBe("84532");
      expect(u.searchParams.get("apikey")).toBe("k");
      return ok([row(5, 0)]);
    }));
    const q = { client: noRpc, chainId: 84532, address: ADDR, fromBlock: 1n, toBlock: 9n, logsApi: "https://explorer-b.test/api", etherscanKey: "k" };
    expect(await getContractLogs(q)).toHaveLength(1);
    expect(calls).toEqual(["explorer-b.test", "api.etherscan.io"]);
    await getContractLogs(q);
    expect(calls.slice(2)).toEqual(["api.etherscan.io"]); // the failing explorer is skipped for a while
  });

  it("treats 'no records found' as empty", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "0", message: "No records found", result: [] }))));
    expect(await getContractLogs({ client: noRpc, chainId: 84532, address: ADDR, fromBlock: 1n, toBlock: 9n, logsApi: "https://explorer-c.test/api" })).toEqual([]);
  });

  it("refuses a silently partial history when only the RPC is left", async () => {
    const rpc = { getLogs: vi.fn(async () => []) } as unknown as PublicClient;
    await expect(getContractLogs({ client: rpc, chainId: 1, address: ADDR, fromBlock: 0n, toBlock: 1_000_000n, logsApi: "none" })).rejects.toThrow(/unavailable/);
    const r = await getContractLogsRange({ client: rpc, chainId: 1, address: ADDR, fromBlock: 0n, toBlock: 1_000_000n, logsApi: "none", maxRpcBlocks: 4_000n });
    expect(r.toBlock).toBe(3_999n); // the indexer gets a bounded step and continues next time
  });
});
