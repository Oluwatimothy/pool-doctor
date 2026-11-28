import { afterEach, describe, expect, it, vi } from "vitest";

// chain.ts builds a viem client at import time; nothing here touches the network.
const { nativeHash, explorerTx } = await import("./chain");

afterEach(() => vi.unstubAllGlobals());

describe("explorer links (the explorer indexes transactions by their native hash)", () => {
  it("looks up an EVM 0x hash through ethereum_tx.ethereumTxHash and links the native hash", async () => {
    const fetchMock = vi.fn(async (url: string) => ({
      json: async () => ({ tx_responses: [{ txhash: "32B9064509677F62A99A9F31AAEAEB8C465E807D6BFFDBD6F9FF272ADE9B1CDA" }] }),
      url,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const h = await nativeHash("0xC174afe6aee44dfe763a39165adbbe6716279f5d4cf6184802c87c651333f75f");
    expect(h).toBe("32B9064509677F62A99A9F31AAEAEB8C465E807D6BFFDBD6F9FF272ADE9B1CDA");
    const called = decodeURIComponent(String(fetchMock.mock.calls[0][0]));
    expect(called).toContain("/cosmos/tx/v1beta1/txs?query=ethereum_tx.ethereumTxHash='0xc174afe6");
    expect(explorerTx(h)).toBe("https://explore.qore.network/tx/32B9064509677F62A99A9F31AAEAEB8C465E807D6BFFDBD6F9FF272ADE9B1CDA");
  });

  it("caches a hash it has already resolved", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await nativeHash("0xc174afe6aee44dfe763a39165adbbe6716279f5d4cf6184802c87c651333f75f");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a native hash unchanged, upper-cased, without a lookup", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await nativeHash("0c74a3c18a16060633eb6604c20a0c91280e209fa5441adafbe45844b3e05974")).toBe(
      "0C74A3C18A16060633EB6604C20A0C91280E209FA5441ADAFBE45844B3E05974",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to the 0x hash when the index has nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ tx_responses: [] }) })));
    expect(await nativeHash("0xdeadbeef")).toBe("0xdeadbeef");
  });
});
