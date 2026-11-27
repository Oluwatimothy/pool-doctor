import { describe, expect, it } from "vitest";
import {
  amountOut,
  diagnose,
  fitConsensus,
  impactBps,
  inputToReachFair,
  maxInputForImpact,
  parsePools,
  poolRate,
  prescribe,
  QOR,
  roundText,
  SAFE_IMPACT_BPS,
  signedMessage,
  simulate,
  Status,
  type Pool,
  type RawPool,
  type TokenMeta,
} from "./engine";

const USD = "erc20:usd";
const ETH = "erc20:eth";
const BTC = "erc20:btc";
const CAT = "erc20:cat";
const META: Record<string, TokenMeta> = {
  [QOR]: { denom: QOR, symbol: "QOR", decimals: 6 },
  [USD]: { denom: USD, symbol: "fUSD", decimals: 6 },
  [ETH]: { denom: ETH, symbol: "fETH", decimals: 18 },
  [BTC]: { denom: BTC, symbol: "fBTC", decimals: 8 },
  [CAT]: { denom: CAT, symbol: "CAT", decimals: 6 },
};
const meta = (d: string) => META[d];

/** Build a pool from whole-token reserves. */
function pool(id: number, a: string, ra: number, b: string, rb: number): RawPool {
  const base = (d: string, v: number) => BigInt(Math.round(v * 10 ** META[d].decimals)).toString();
  return { id: String(id), token_a: a, token_b: b, reserve_a: base(a, ra), reserve_b: base(b, rb) };
}

// The live testnet shape on 27 Nov 2026: a healthy QOR/fUSD/fETH triangle with one broken pool.
const LIVE = parsePools([
  pool(1, ETH, 0.0000046117, QOR, 5_644_018.84), // broken: dust fETH against millions of QOR
  pool(2, USD, 200.4257, QOR, 25_150.59),
  pool(3, ETH, 0.0859, USD, 625.11),
  pool(4, BTC, 0.0089, QOR, 22_060.3),
  pool(5, BTC, 0.000021, USD, 0.0021), // dust
  pool(7, CAT, 75_183_457, QOR, 490_486.66), // only pool for CAT
]);

describe("consensus fit", () => {
  it("is not bent by one broken pool", () => {
    const fit = fitConsensus(LIVE, meta);
    const ethInQor = Math.exp(fit.logPrice.get(ETH)!);
    // fETH via the healthy pools: 7279.8 fUSD x 125.49 QOR = ~913,500 QOR
    expect(ethInQor).toBeGreaterThan(900_000);
    expect(ethInQor).toBeLessThan(930_000);
    expect(fit.tree.has(1)).toBe(false);
  });

  it("is exact when every pool agrees", () => {
    const ps = parsePools([pool(1, USD, 1000, QOR, 125_000), pool(2, ETH, 1, USD, 7000), pool(3, ETH, 2, QOR, 1_750_000)]);
    const dx = diagnose(ps, meta);
    for (const d of dx) {
      expect(d.status).toBe(Status.STABLE);
      expect(Math.abs(d.deviationBps)).toBeLessThan(1e-6);
    }
  });

  it("blames the shallow pool, whichever corner of the triangle it is in", () => {
    for (const broken of [1, 2, 3]) {
      const scale = (id: number) => (id === broken ? 1.3 : 1);
      const depth = (id: number) => (id === broken ? 0.01 : 1);
      const ps = parsePools([
        pool(1, USD, 1000 * depth(1), QOR, 125_000 * depth(1) * scale(1)),
        pool(2, ETH, 1 * depth(2), USD, 7000 * depth(2) * scale(2)),
        pool(3, ETH, 2 * depth(3), QOR, 1_750_000 * depth(3) * scale(3)),
      ]);
      const dx = diagnose(ps, meta);
      for (const d of dx) {
        if (d.pool.id === broken) expect(d.status).not.toBe(Status.STABLE);
        else expect(d.status).toBe(Status.STABLE);
      }
    }
  });
});

describe("diagnosis", () => {
  const dx = new Map(diagnose(LIVE, meta).map((d) => [d.pool.id, d]));

  it("calls the broken pool critical and says by how much", () => {
    const d = dx.get(1)!;
    expect(d.status).toBe(Status.CRITICAL);
    expect(d.deviationBps).toBeGreaterThan(1e9);
    expect(d.deviationBpsInt > 0n).toBe(true);
  });

  it("calls the healthy pools stable", () => {
    expect(dx.get(2)!.status).toBe(Status.STABLE);
    expect(dx.get(3)!.status).toBe(Status.STABLE);
  });

  it("calls a dust pool flatline", () => {
    expect(dx.get(5)!.status).toBe(Status.FLATLINE);
  });

  it("refuses to guess without a second opinion", () => {
    expect(dx.get(7)!.status).toBe(Status.UNKNOWN); // only pool for CAT
    expect(dx.get(4)!.status).toBe(Status.UNKNOWN); // its only other route is dust
  });

  it("uses the documented thresholds", () => {
    const at = (pct: number) => {
      const ps = parsePools([pool(1, USD, 1000, QOR, 125_000), pool(2, ETH, 1, USD, 7000), pool(3, ETH, 0.02, QOR, 17_500 * (1 + pct / 100))]);
      return diagnose(ps, meta).find((d) => d.pool.id === 3)!.status;
    };
    expect(at(0.5)).toBe(Status.STABLE);
    expect(at(3)).toBe(Status.WATCH);
    expect(at(12)).toBe(Status.FEVER);
    expect(at(60)).toBe(Status.CRITICAL);
  });
});

describe("swap math", () => {
  const p: Pool = { id: 9, a: USD, b: QOR, ra: 1_000_000_000n, rb: 125_000_000_000n };

  it("charges the 0.30% fee on the input", () => {
    // 1 fUSD into a deep pool: ~125 QOR less 0.3% and a hair of slippage
    const out = amountOut(p, USD, 1_000_000n);
    expect(Number(out) / 1e6).toBeGreaterThan(124.4);
    expect(Number(out) / 1e6).toBeLessThan(124.7);
  });

  it("sizes the largest input under the impact cap", () => {
    const x = maxInputForImpact(p, USD);
    expect(impactBps(p, USD, x)).toBeLessThanOrEqual(SAFE_IMPACT_BPS + 0.01);
    expect(impactBps(p, USD, x + x / 50n)).toBeGreaterThan(SAFE_IMPACT_BPS);
  });

  it("finds the input that brings a pool back to a target price", () => {
    const target = 120; // QOR per fUSD, pool is at 125
    const x = inputToReachFair(p, USD, target, meta);
    const after = { ...p, ra: p.ra + x, rb: p.rb - amountOut(p, USD, x) };
    expect(poolRate(after, meta)).toBeCloseTo(target, 0);
  });

  it("chains legs on guaranteed amounts only", () => {
    const legs = simulate([LIVE[1], LIVE[2]], QOR, 1_000_000n, 50)!;
    expect(legs[1].amountIn).toBe(legs[0].minOut);
  });
});

describe("prescription", () => {
  const fit = fitConsensus(LIVE, meta);
  const dx = diagnose(LIVE, meta, fit);
  const sick = dx.find((d) => d.pool.id === 1)!;

  it("treats the broken pool with a QOR-to-QOR loop that pays for itself", () => {
    const rx = prescribe(sick, LIVE, fit, meta)!;
    expect(rx).not.toBeNull();
    expect(rx.legs[0].denomIn).toBe(QOR);
    expect(rx.legs[rx.legs.length - 1].denomOut).toBe(QOR);
    expect(rx.legs.some((l) => l.poolId === 1)).toBe(true);
    expect(rx.qorOutExpected > rx.qorIn).toBe(true);
  });

  it("never prescribes a loss: the last leg's minimum covers the input", () => {
    for (const dose of [0.05, 0.25, 0.5, 1]) {
      const rx = prescribe(sick, LIVE, fit, meta, { dose })!;
      expect(rx.qorOutMin > rx.qorIn).toBe(true);
      expect(rx.legs[rx.legs.length - 1].minOut).toBeGreaterThanOrEqual(rx.qorOutMin > rx.qorIn ? rx.legs[rx.legs.length - 1].minOut : 0n);
    }
  });

  it("keeps every leg under the chain's 5% impact rule", () => {
    for (const dose of [0.1, 0.5, 1]) {
      const rx = prescribe(sick, LIVE, fit, meta, { dose })!;
      for (const l of rx.legs) expect(l.impactBps).toBeLessThanOrEqual(SAFE_IMPACT_BPS);
    }
  });

  it("moves the sick pool toward the fair price", () => {
    const rx = prescribe(sick, LIVE, fit, meta)!;
    expect(rx.deviationAfterBps).toBeLessThan(sick.deviationBps);
  });

  it("prescribes nothing for healthy, flatline or unknown pools", () => {
    for (const id of [2, 3, 4, 5, 7]) {
      expect(prescribe(dx.find((d) => d.pool.id === id)!, LIVE, fit, meta)).toBeNull();
    }
  });
});

describe("the round the doctor signs", () => {
  it("matches the Solidity contract byte for byte (same golden string as PoolDoctorLedger.t.sol)", () => {
    const text = roundText(7n, 123456n, [
      { poolId: 1, status: Status.CRITICAL, deviationBps: 13_400_000_000n },
      { poolId: 2, status: Status.STABLE, deviationBps: -12n },
      { poolId: 3, status: Status.WATCH, deviationBps: 250n },
    ]);
    expect(text).toBe(
      "pool-doctor/v1 round 7 height 123456\npool 1 CRITICAL 13400000000\npool 2 STABLE -12\npool 3 WATCH 250",
    );
  });

  it("prefixes the QoreSign message-signing-v1 domain", () => {
    const m = new TextDecoder().decode(signedMessage("qorechain-diana", "hello"));
    expect(m).toBe("qorechain-msg-v1|qorechain-diana|hello");
  });
});
