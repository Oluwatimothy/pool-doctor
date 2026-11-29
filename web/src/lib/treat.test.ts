import { afterEach, describe, expect, it, vi } from "vitest";
import { qorechainTypes } from "@qorechain/sdk";
import { amountOut, QOR, SAFE_IMPACT_BPS, simulate, simulateDetailed, type Leg, type Pool } from "./engine";
import { ago } from "./format";

// chain.ts builds a viem client at import time; nothing here touches the network.
const { treatWithQorex } = await import("./chain");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const U = "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA";
const E = "erc20:0xeth";
const pool = (id: number, a: string, ra: bigint, b: string, rb: bigint): Pool => ({ id, a, b, ra, rb });
const SENDER = "qor1p5j6d9jv52k58ma0x3amvvrsls54s8373mzswl";

describe("treating a pool through QoreX", () => {
  const legs: Leg[] = [
    { poolId: 2, denomIn: QOR, denomOut: U, amountIn: 5_000_000n, expectedOut: 39_000n, minOut: 38_805n, impactBps: 200 },
    { poolId: 1, denomIn: U, denomOut: E, amountIn: 38_805n, expectedOut: 7n, minOut: 6n, impactBps: 300 },
  ];

  it("sends every leg as one hybrid-signed transaction, each with its own minimum", async () => {
    const signAndBroadcast = vi.fn(async (_req: { chainId: string; messages: { typeUrl: string; value: Uint8Array }[]; memo?: string; gasLimit?: number }) => ({ txHash: "AB", code: 0 }));
    vi.stubGlobal("window", { qorex: { native: { signAndBroadcast } } });
    await treatWithQorex(SENDER, legs, 1);
    const req = signAndBroadcast.mock.calls[0][0];
    expect(req.chainId).toBe("qorechain-diana");
    expect(req.memo).toBe("Pool Doctor: treat pool 1");
    expect(req.gasLimit).toBe(250_000 + 2 * 200_000);
    expect(req.messages.map((m) => m.typeUrl)).toEqual(["/qorechain.amm.v1.MsgSwapExactIn", "/qorechain.amm.v1.MsgSwapExactIn"]);
    const decoded = req.messages.map((m) => qorechainTypes.amm.MsgSwapExactIn.decode(m.value));
    expect(decoded[0]).toMatchObject({ sender: SENDER, poolId: "2", tokenIn: { denom: QOR, amount: "5000000" }, denomOut: U, minOut: "38805" });
    expect(decoded[1]).toMatchObject({ poolId: "1", tokenIn: { denom: U, amount: "38805" }, denomOut: E, minOut: "6" });
  });

  it("refuses without QoreX", async () => {
    vi.stubGlobal("window", {});
    await expect(treatWithQorex(SENDER, legs, 1)).rejects.toThrow("QoreX is not installed.");
  });
});

describe("why a simulated route cannot run", () => {
  const deep = pool(2, U, 1_000_000_000n, QOR, 1_000_000_000n);

  it("names the impact rule when a leg would move a pool too far", () => {
    expect(simulateDetailed([deep], QOR, 200_000_000n, 50)).toEqual({ fail: "impact" });
  });

  it("names a zero output when the amount is too small to come back", () => {
    const thin = pool(9, E, 3n, QOR, 1_000_000_000_000n);
    expect(simulateDetailed([thin], QOR, 1_000n, 50)).toEqual({ fail: "zero" });
    expect(simulate([thin], QOR, 1_000n, 50)).toBeNull();
  });

  it("chains legs on the guaranteed amount, not the hoped-for one", () => {
    const next = pool(3, U, 1_000_000_000n, E, 1_000_000_000n);
    const r = simulateDetailed([deep, next], QOR, 1_000_000n, 100);
    if (!("legs" in r)) throw new Error("expected legs");
    expect(r.legs[1].amountIn).toBe(r.legs[0].minOut);
    expect(r.legs[1].amountIn).toBeLessThan(r.legs[0].expectedOut);
    expect(r.legs.every((l) => l.impactBps <= SAFE_IMPACT_BPS)).toBe(true);
    expect(r.legs[0].expectedOut).toBe(amountOut(deep, QOR, 1_000_000n));
  });
});

describe("how long ago a certificate was issued", () => {
  it.each([
    [0, "0s ago"], [59, "59s ago"], [60, "1 min ago"], [3599, "60 min ago"], [3600, "1 h ago"], [86_399, "24 h ago"], [86_400, "1 d ago"], [9 * 86_400, "9 d ago"],
  ])("%d seconds -> %s", (s, want) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
    expect(ago(Date.now() / 1000 - s)).toBe(want);
  });

  it("never says a time in the future", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
    expect(ago(Date.now() / 1000 + 300)).toBe("0s ago");
  });
});
