import { describe, expect, it } from "vitest";
import { classify, fitConsensus, isInCycle, maxInputForImpact, impactBps, parsePools, prescribe, QOR, route, roundText, SAFE_IMPACT_BPS, Status, diagnose, type Pool, type TokenMeta } from "./engine";

const U = "erc20:usd";
const E = "erc20:eth";
const B = "erc20:btc";
const META: Record<string, TokenMeta> = {
  [QOR]: { denom: QOR, symbol: "QOR", decimals: 6 },
  [U]: { denom: U, symbol: "fUSD", decimals: 6 },
  [E]: { denom: E, symbol: "fETH", decimals: 18 },
  [B]: { denom: B, symbol: "fBTC", decimals: 8 },
};
const meta = (d: string) => META[d];
const p = (id: number, a: string, ra: number, b: string, rb: number) => ({
  id: String(id), token_a: a, token_b: b,
  reserve_a: BigInt(Math.round(ra * 10 ** META[a].decimals)).toString(),
  reserve_b: BigInt(Math.round(rb * 10 ** META[b].decimals)).toString(),
});

describe("status boundaries are exact", () => {
  it.each([
    [0, Status.STABLE], [99.9, Status.STABLE], [100, Status.WATCH], [499, Status.WATCH],
    [500, Status.FEVER], [2499, Status.FEVER], [2500, Status.CRITICAL], [1e10, Status.CRITICAL],
  ])("%d bps -> %s", (bps, s) => expect(classify(bps)).toBe(s));
});

describe("routing for a treatment", () => {
  const pools = parsePools([p(1, E, 0.000004, QOR, 5_000_000), p(2, U, 200, QOR, 25_000), p(3, E, 0.08, U, 600), p(5, B, 0.00002, U, 0.002)]);
  const depth = fitConsensus(pools, meta).depthQor;

  it("never routes through the sick pool itself", () => {
    const r = route(QOR, E, pools, 1, depth)!;
    expect(r.map((x) => x.id)).toEqual([2, 3]);
  });

  it("never routes through a dust pool", () => {
    expect(route(QOR, B, pools, 99, depth)).toBeNull(); // fBTC is only reachable through dust pool 5
  });

  it("returns an empty route when already holding the token", () => {
    expect(route(QOR, QOR, pools, 1, depth)).toEqual([]);
  });
});

describe("second opinions", () => {
  const tri = parsePools([p(1, U, 100, QOR, 12_500), p(2, E, 1, U, 7000), p(3, E, 1, QOR, 875_000), p(4, B, 1, QOR, 2_000_000)]);
  it("a pool on a cycle has one; a dangling pool does not", () => {
    expect(isInCycle(tri[0], tri)).toBe(true);
    expect(isInCycle(tri[3], tri)).toBe(false);
  });
});

describe("impact cap on either side of a pool", () => {
  const pool: Pool = { id: 1, a: U, b: QOR, ra: 1_000_000_000n, rb: 125_000_000_000n };
  it("sizes the largest input for token B as well as token A", () => {
    const x = maxInputForImpact(pool, QOR);
    expect(impactBps(pool, QOR, x)).toBeLessThanOrEqual(SAFE_IMPACT_BPS + 0.01);
    expect(impactBps(pool, QOR, x * 2n)).toBeGreaterThan(SAFE_IMPACT_BPS);
  });
});

describe("prescription options", () => {
  const pools = parsePools([p(1, E, 0.0000046, QOR, 5_644_018), p(2, U, 200, QOR, 25_150), p(3, E, 0.0859, U, 625)]);
  const fit = fitConsensus(pools, meta);
  const sick = diagnose(pools, meta, fit).find((d) => d.pool.id === 1)!;

  it("a smaller dose spends less QOR and moves the pool less", () => {
    const small = prescribe(sick, pools, fit, meta, { dose: 0.1 })!;
    const full = prescribe(sick, pools, fit, meta, { dose: 1 })!;
    expect(small.qorIn < full.qorIn).toBe(true);
    expect(small.deviationAfterBps).toBeGreaterThan(full.deviationAfterBps);
  });

  it("every leg's minimum is its expected output less exactly the slippage allowance, and the profit guard holds", () => {
    for (const slip of [10, 50, 300]) {
      const rx = prescribe(sick, pools, fit, meta, { slippageBps: slip })!;
      for (const l of rx.legs) expect(l.minOut).toBe((l.expectedOut * BigInt(10_000 - slip)) / 10_000n);
      expect(rx.qorOutMin > rx.qorIn).toBe(true);
    }
  });
});

describe("round text", () => {
  it("names every status the contract knows, in its order", () => {
    const t = roundText(1n, 2n, [0, 1, 2, 3, 4, 5].map((s) => ({ poolId: s + 1, status: s as Status, deviationBps: 0n })));
    expect(t.split("\n").slice(1).map((l) => l.split(" ")[2])).toEqual(["STABLE", "WATCH", "FEVER", "CRITICAL", "FLATLINE", "UNKNOWN"]);
  });
});
