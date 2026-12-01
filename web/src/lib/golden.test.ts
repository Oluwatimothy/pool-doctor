import { describe, expect, it } from "vitest";
import { diagnose, fitConsensus, parsePools, roundText, signedMessage, Status, type RawPool } from "./engine";
import { tokenMeta } from "./tokens";

/**
 * Golden: the native AMM pools on qorechain-diana at height 10,999,486 (REST, x-cosmos-block-height),
 * the exact state the doctor diagnosed for round 3 (certify tx 0xed99b825…7612de, 30 Nov 2026).
 */
const FETH = "erc20:0x02292293c13880a26242690eb70a0e42B8E91c28";
const FUSD = "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA";
const FBTC = "erc20:0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A";
const QWAKK = "erc20:0xa5b3c3Fb92E2E89555F9909b9004C65F3542eE23";
const QCAT = "erc20:0x36a4D630898e22dedD8eF5978FC8C527D1698456";
const R3: RawPool[] = [
  { id: "1", token_a: FETH, reserve_a: "4151750180200", token_b: "uqor", reserve_b: "8369772721193" },
  { id: "2", token_a: FUSD, reserve_a: "214429171", token_b: "uqor", reserve_b: "45699112442" },
  { id: "3", token_a: FETH, reserve_a: "66735203269724877", token_b: FUSD, reserve_b: "818440923" },
  { id: "4", token_a: FBTC, reserve_a: "868511", token_b: "uqor", reserve_b: "28601872832" },
  { id: "5", token_a: FBTC, reserve_a: "122179", token_b: FUSD, reserve_b: "122423" },
  { id: "6", token_a: QWAKK, reserve_a: "168734298098003", token_b: "uqor", reserve_b: "2420459546328" },
  { id: "7", token_a: QCAT, reserve_a: "84538725367406", token_b: "uqor", reserve_b: "16727350844346" },
];
/** The text the doctor signed for round 3, as the ledger stores it. */
const SIGNED_R3 = [
  "pool-doctor/v1 round 3 height 10999486",
  "pool 1 CRITICAL 7713041021",
  "pool 2 STABLE 0",
  "pool 3 STABLE 0",
  "pool 4 STABLE 0",
  "pool 5 CRITICAL -9935",
  "pool 6 UNKNOWN 0",
  "pool 7 UNKNOWN 0",
].join("\n");

describe("golden: round 3 on diana", () => {
  const pools = parsePools(R3);
  const dx = diagnose(pools, tokenMeta, fitConsensus(pools, tokenMeta));
  const entries = dx.map((d) => ({ poolId: d.pool.id, status: d.status, deviationBps: d.deviationBpsInt }));

  it("rebuilds, byte for byte, the round the doctor signed and the ledger verified", () => {
    expect(roundText(3n, 10_999_486n, entries)).toBe(SIGNED_R3);
    expect(signedMessage("qorechain-diana", SIGNED_R3)).toHaveLength(202); // "signed 202 bytes with ML-DSA-87", as npm run rounds reported
  });

  it("finds pool 1 (fETH/QOR) about 770,000x overpriced and pool 5 (fBTC/fUSD) 99% under", () => {
    const by = new Map(dx.map((d) => [d.pool.id, d]));
    expect(by.get(1)!.status).toBe(Status.CRITICAL);
    expect(Number(by.get(1)!.deviationBpsInt) / 10_000).toBeGreaterThan(700_000);
    expect(by.get(5)!.status).toBe(Status.CRITICAL);
    expect(by.get(5)!.deviationBpsInt).toBe(-9935n);
  });

  it("calls the three pools that agree with each other healthy, and leaves single-pool tokens unknown", () => {
    const st = Object.fromEntries(dx.map((d) => [d.pool.id, d.status]));
    expect([st[2], st[3], st[4]]).toEqual([Status.STABLE, Status.STABLE, Status.STABLE]);
    expect([st[6], st[7]]).toEqual([Status.UNKNOWN, Status.UNKNOWN]); // QWAKK and QCAT have one pool each: no second opinion
  });

  it("is deterministic: same snapshot, same diagnosis", () => {
    const again = diagnose(parsePools(R3), tokenMeta);
    expect(again.map((d) => [d.pool.id, d.status, d.deviationBpsInt])).toEqual(dx.map((d) => [d.pool.id, d.status, d.deviationBpsInt]));
  });
});
