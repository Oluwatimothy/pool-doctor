import { afterEach, describe, expect, it, vi } from "vitest";
import { KNOWN_TOKENS, resolveTokens, tokenMeta } from "./tokens";

afterEach(() => vi.unstubAllGlobals());

/** ABI-encode a string return value, as an ERC-20 symbol() call answers. */
const abiString = (s: string) => {
  const hex = [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return "0x" + (32).toString(16).padStart(64, "0") + s.length.toString(16).padStart(64, "0") + hex.padEnd(64, "0");
};

describe("token metadata", () => {
  it("knows every token in the diana pools, with the decimals their contracts report", () => {
    expect(tokenMeta("uqor")).toMatchObject({ symbol: "QOR", decimals: 6 });
    expect(tokenMeta("erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA")).toMatchObject({ symbol: "fUSD", decimals: 6 });
    expect(tokenMeta("erc20:0x02292293c13880a26242690eb70a0e42B8E91c28")).toMatchObject({ symbol: "fETH", decimals: 18 });
    expect(tokenMeta("erc20:0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A")).toMatchObject({ symbol: "fBTC", decimals: 8 });
    expect(Object.keys(KNOWN_TOKENS)).toHaveLength(6);
  });

  it("shows an unknown ERC-20 with a short name instead of crashing", () => {
    expect(tokenMeta("erc20:0xABCDEF0000000000000000000000000000000001").symbol).toBe("0xABCD…");
  });

  it("reads symbol and decimals of a new token from its contract (eth_call)", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const { params } = JSON.parse(init.body);
        calls.push(params[0].data);
        const result = params[0].data === "0x95d89b41" ? abiString("QDOG") : "0x" + (9).toString(16).padStart(64, "0");
        return { json: async () => ({ result }) };
      }),
    );
    const d = "erc20:0x1111111111111111111111111111111111111111";
    await resolveTokens([d, "uqor"], "https://evm.example");
    expect(tokenMeta(d)).toMatchObject({ symbol: "QDOG", decimals: 9 });
    expect(calls.sort()).toEqual(["0x313ce567", "0x95d89b41"]); // decimals(), symbol(); nothing for uqor
  });

  it("keeps the fallback when the contract does not answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ result: "0x" }) })));
    const d = "erc20:0x2222222222222222222222222222222222222222";
    await resolveTokens([d], "https://evm.example");
    expect(tokenMeta(d).decimals).toBe(6);
  });
});
