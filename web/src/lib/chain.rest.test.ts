import { afterEach, describe, expect, it, vi } from "vitest";
import type { Leg } from "./engine";

// chain.ts builds a viem client at import time; nothing here touches the network.
const { chainQuote, connectQorex, fetchBalances, fetchHeight, fetchPools, verifyLegsWithChain, waitForTx } = await import("./chain");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const notFound = { ok: false, status: 404, json: async () => ({}) };
const FUSD = "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA";
const leg = (poolId: number, minOut: bigint): Leg => ({ poolId, denomIn: "uqor", denomOut: FUSD, amountIn: 1_000_000n, expectedOut: minOut + 10n, minOut, impactBps: 120 });

describe("reading the chain over REST", () => {
  it("reads pools, the latest height (as a bigint) and balances (as a map)", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith("/pools")) return ok({ pools: [{ id: "1" }, { id: "2" }] });
        if (url.includes("blocks/latest")) return ok({ block: { header: { height: "10912345", time: "2026-11-28T10:00:00Z" } } });
        return ok({ balances: [{ denom: "uqor", amount: "99999999999999999999" }, { denom: FUSD, amount: "5" }] });
      }),
    );
    expect(await fetchPools()).toHaveLength(2);
    expect(await fetchHeight()).toEqual({ height: 10_912_345n, time: "2026-11-28T10:00:00Z" });
    const b = await fetchBalances("qor1p5j6d9jv52k58ma0x3amvvrsls54s8373mzswl");
    expect(b.get("uqor")).toBe(99_999_999_999_999_999_999n); // no float rounding
    expect(b.get(FUSD)).toBe(5n);
    expect(urls.every((u) => u.startsWith("/lcd/"))).toBe(true);
  });

  it("turns an HTTP error into a thrown error that names the path", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => notFound));
    await expect(fetchPools()).rejects.toThrow("/qorechain/amm/v1/pools: HTTP 404");
  });

  it("asks the AMM module for its own quote, with the ERC-20 denom URL-encoded", async () => {
    const f = vi.fn(async (_url: string) => ok({ amount_out: "4975", fee: "15", impact_bps: 37 }));
    vi.stubGlobal("fetch", f);
    expect(await chainQuote(3, FUSD, 5000n)).toEqual({ amountOut: 4975n, fee: 15n, impactBps: 37 });
    expect(f.mock.calls[0][0]).toBe(`/lcd/qorechain/amm/v1/quote/exact_in?pool_id=3&denom_in=erc20%3A0x97143B771D34ddb9130b807b135Ae675A5a963CA&amount_in=5000`);
  });
});

describe("the chain's second opinion on a prescription", () => {
  const quotes = (answers: { amount_out: string; impact_bps: number }[]) => {
    let i = 0;
    vi.stubGlobal("fetch", vi.fn(async () => ok({ fee: "0", ...answers[i++] })));
  };

  it("passes when every leg's chain quote meets its minOut and stays under 5% impact", async () => {
    quotes([{ amount_out: "900", impact_bps: 100 }, { amount_out: "500", impact_bps: 499 }]);
    const r = await verifyLegsWithChain([leg(1, 900n), leg(2, 500n)]);
    expect(r.ok).toBe(true);
    expect(r.quotes.map((q) => q.amountOut)).toEqual([900n, 500n]);
  });

  it("fails if any one leg would come back short, even by one unit", async () => {
    quotes([{ amount_out: "900", impact_bps: 100 }, { amount_out: "499", impact_bps: 10 }]);
    expect((await verifyLegsWithChain([leg(1, 900n), leg(2, 500n)])).ok).toBe(false);
  });

  it("fails at exactly 500 bps, where the AMM itself refuses the swap", async () => {
    quotes([{ amount_out: "1000", impact_bps: 500 }]);
    expect((await verifyLegsWithChain([leg(1, 900n)])).ok).toBe(false);
  });
});

describe("waiting for a transaction", () => {
  it("retries until the transaction is indexed, then reports its result", async () => {
    vi.useFakeTimers();
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (++n < 3 ? notFound : ok({ tx_response: { code: 0, height: "10912400", raw_log: "" } }))));
    const p = waitForTx("ABC");
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toEqual({ code: 0, height: "10912400", rawLog: "" });
    expect(n).toBe(3);
  });

  it("gives up with null after the last try", async () => {
    vi.useFakeTimers();
    const f = vi.fn(async () => notFound);
    vi.stubGlobal("fetch", f);
    const p = waitForTx("ABC", 4);
    await vi.advanceTimersByTimeAsync(4 * 1500);
    expect(await p).toBeNull();
    expect(f).toHaveBeenCalledTimes(4);
  });
});

describe("connecting QoreX", () => {
  const withQorex = (native: unknown) => vi.stubGlobal("window", { qorex: native ? { native } : undefined });
  const key = { bech32Address: "qor1p5j6d9jv52k58ma0x3amvvrsls54s8373mzswl", algo: "hybrid", name: "Doctor" };

  it("says so plainly when QoreX is missing", async () => {
    withQorex(undefined);
    await expect(connectQorex()).rejects.toThrow("QoreX is not installed in this browser.");
  });

  it("refuses an old build that cannot send transactions", async () => {
    withQorex({ capabilities: ["signArbitrary"], enable: vi.fn(), getKey: vi.fn() });
    await expect(connectQorex()).rejects.toThrow(/cannot send transactions/);
  });

  it("enables testnet and returns the account", async () => {
    const enable = vi.fn(async () => {});
    withQorex({ capabilities: ["signAndBroadcast"], enable, getKey: async () => key });
    expect(await connectQorex()).toEqual({ address: key.bech32Address, name: "Doctor" });
    expect(enable).toHaveBeenCalledWith("qorechain-diana");
  });

  it("explains how to switch when QoreX is on mainnet", async () => {
    withQorex({ enable: async () => { throw new Error("chain id does not match the active network (qorechain-vladi)"); }, getKey: vi.fn() });
    await expect(connectQorex()).rejects.toThrow(/click the version number at the bottom of QoreX 7 times/);
  });

  it("passes other errors through untouched", async () => {
    withQorex({ enable: async () => { throw new Error("User rejected"); }, getKey: vi.fn() });
    await expect(connectQorex()).rejects.toThrow("User rejected");
  });
});
