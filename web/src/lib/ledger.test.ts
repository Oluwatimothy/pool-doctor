import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePqcKeypair, pqcSign } from "@qorechain/sdk";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  toHex,
  type Hex,
} from "viem";
import { roundText, signedMessage, Status, STATUS_NAMES } from "./engine";
import { LEDGER_ABI, LEDGER_ADDRESS } from "./ledger-abi";

// chain.ts builds a viem client at import time; every RPC call below is answered by a mock.
const { explorerAddress, explorerEvmTx, LEDGER_DEPLOY_BLOCK, readLedger, readRounds, verifyRoundInBrowser } = await import("./chain");

afterEach(() => vi.unstubAllGlobals());

const DOCTOR = "0x0d25A6964CA2AD43eFaf347Bb63070fc29581e3E" as const;
const KEY_STATUS = "0x0000000000000000000000000000000000000a02";
type Req = { id: number; method: string; params: unknown[] };

/** A tiny JSON-RPC node: `answer` returns the `result` for each request. */
function node(answer: (r: Req) => unknown) {
  const seen: Req[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const one = (r: Req) => (seen.push(r), { jsonrpc: "2.0", id: r.id, result: answer(r) });
      const out = Array.isArray(body) ? body.map(one) : one(body);
      return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
    }),
  );
  return seen;
}

/** Answer eth_call to the ledger by decoding the call and encoding `fn(name, args)`. */
const ledgerCall = (r: Req, fn: (name: string, args: readonly unknown[]) => unknown) => {
  const { to, data } = r.params[0] as { to: string; data: Hex };
  if (to.toLowerCase() !== LEDGER_ADDRESS.toLowerCase()) return undefined;
  const { functionName, args } = decodeFunctionData({ abi: LEDGER_ABI, data });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return encodeFunctionResult({ abi: LEDGER_ABI, functionName, result: fn(functionName, args ?? []) } as any);
};

describe("reading the ledger", () => {
  it("reads the doctor, the last round and every pool's latest certificate", async () => {
    const rows: Record<number, [number, bigint, bigint, bigint, bigint]> = {
      1: [Status.CRITICAL, 13_400_000_000n, 2n, 10_880_000n, 1_764_300_000n],
      7: [Status.STABLE, -12n, 2n, 10_880_000n, 1_764_300_000n],
    };
    node((r) =>
      r.method === "eth_call"
        ? ledgerCall(r, (name, args) => {
            if (name === "doctor") return DOCTOR;
            if (name === "lastRound") return 2n;
            if (name === "knownPools") return [1, 7];
            const [status, deviationBps, round, height, issuedAt] = rows[Number(args[0])];
            return { status, deviationBps, round, height, issuedAt };
          })
        : undefined,
    );
    const s = await readLedger();
    expect(s.doctor).toBe(DOCTOR);
    expect(s.lastRound).toBe(2n);
    expect([...s.checkups.keys()]).toEqual([1, 7]);
    expect(s.checkups.get(1)).toEqual({ poolId: 1, status: Status.CRITICAL, deviationBps: 13_400_000_000n, round: 2n, height: 10_880_000n, issuedAt: 1_764_300_000n });
    expect(s.checkups.get(7)?.deviationBps).toBe(-12n);
  });

  it("finds certified rounds newest first, paging back no further than the deploy block", async () => {
    const ev = LEDGER_ABI.find((x) => x.type === "event" && x.name === "RoundCertified")!;
    const head = LEDGER_DEPLOY_BLOCK + 20_000n;
    const log = (round: bigint, block: bigint) => ({
      address: LEDGER_ADDRESS,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      topics: encodeEventTopics({ abi: [ev] as any, eventName: "RoundCertified", args: { round } }),
      data: encodeAbiParameters(
        [{ type: "uint64" }, { type: "uint256" }, { type: "bytes32" }, { type: "address" }],
        [block - 5n, 7n, `0x${"ab".repeat(32)}`, DOCTOR],
      ),
      blockNumber: toHex(block),
      transactionHash: `0x${round.toString(16).padStart(64, "0")}`,
      transactionIndex: "0x0",
      blockHash: `0x${"11".repeat(32)}`,
      logIndex: "0x0",
      removed: false,
    });
    const ranges: [bigint, bigint][] = [];
    node((r) => {
      if (r.method === "eth_blockNumber") return toHex(head);
      if (r.method === "eth_getLogs") {
        const { fromBlock, toBlock } = r.params[0] as { fromBlock: Hex; toBlock: Hex };
        const [from, to] = [BigInt(fromBlock), BigInt(toBlock)];
        ranges.push([from, to]);
        return [log(1n, LEDGER_DEPLOY_BLOCK + 10n), log(2n, LEDGER_DEPLOY_BLOCK + 12_000n), log(3n, head - 1n)]
          .filter((l) => BigInt(l.blockNumber) >= from && BigInt(l.blockNumber) <= to);
      }
      return undefined;
    });
    const rounds = await readRounds();
    expect(rounds.map((x) => x.round)).toEqual([3n, 2n, 1n]);
    expect(rounds[0]).toMatchObject({ height: head - 6n, pools: 7n, blockNumber: head - 1n });
    expect(ranges.every(([f, t]) => t - f <= 8_999n && f >= LEDGER_DEPLOY_BLOCK)).toBe(true);
    expect(ranges.at(-1)![0]).toBe(LEDGER_DEPLOY_BLOCK);
  });

  it("stops paging once it has enough rounds", async () => {
    let pages = 0;
    node((r) => {
      if (r.method === "eth_blockNumber") return toHex(LEDGER_DEPLOY_BLOCK + 1_000_000n);
      if (r.method === "eth_getLogs") pages++;
      return [];
    });
    await readRounds(0);
    expect(pages).toBe(0);
  });
});

describe("re-verifying a round in the browser with real ML-DSA-87", () => {
  const kp = generatePqcKeypair();
  const entries = [
    { poolId: 1, status: Status.CRITICAL, deviationBps: 13_400_000_000n },
    { poolId: 2, status: Status.STABLE, deviationBps: -12n },
  ];
  const text = roundText(3n, 10_900_000n, entries);
  const message = signedMessage("qorechain-diana", text);
  const goodSig = pqcSign(kp.secretKey, message);

  function chainWith(sig: Uint8Array, opts: { pop?: boolean; contractText?: string } = {}) {
    const input = encodeFunctionData({
      abi: LEDGER_ABI,
      functionName: "certify",
      args: [3n, 10_900_000n, entries.map((e) => e.poolId), entries.map((e) => e.status), entries.map((e) => e.deviationBps), toHex(sig)],
    });
    const contractText = opts.contractText ?? text;
    return node((r) => {
      if (r.method === "eth_getTransactionByHash")
        return {
          hash: r.params[0], input, from: DOCTOR, to: LEDGER_ADDRESS, value: "0x0", gas: "0x1", gasPrice: "0x1", nonce: "0x1",
          blockHash: `0x${"22".repeat(32)}`, blockNumber: "0x1", transactionIndex: "0x0", type: "0x0", chainId: "0x2648", v: "0x1b", r: "0x1", s: "0x1",
        };
      if (r.method !== "eth_call") return undefined;
      const { to } = r.params[0] as { to: string };
      if (to.toLowerCase() === KEY_STATUS)
        return encodeAbiParameters([{ type: "bool" }, { type: "uint8" }, { type: "bytes" }, { type: "bool" }], [true, 1, toHex(kp.publicKey), opts.pop ?? true]);
      return ledgerCall(r, (name) =>
        name === "roundText" ? toHex(contractText) : toHex(signedMessage("qorechain-diana", contractText)),
      );
    });
  }

  it("takes the signature from the calldata, fetches the doctor's key and verifies it locally", async () => {
    chainWith(goodSig);
    const v = await verifyRoundInBrowser(`0x${"cd".repeat(32)}`, DOCTOR);
    expect(v.valid).toBe(true);
    expect(v.text).toBe(text);
    expect(v.signatureBytes).toBe(4627);
    expect(v.publicKeyBytes).toBe(2592);
    expect(v.possessionProven).toBe(true);
    expect(v.keyFingerprint).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  });

  it("fails when one byte of the signature is flipped", async () => {
    const bad = goodSig.slice();
    bad[100] ^= 1;
    chainWith(bad);
    expect((await verifyRoundInBrowser(`0x${"cd".repeat(32)}`, DOCTOR)).valid).toBe(false);
  });

  it("fails when the round text differs from what the doctor signed", async () => {
    chainWith(goodSig, { contractText: text.replace("CRITICAL", "STABLE") });
    expect((await verifyRoundInBrowser(`0x${"cd".repeat(32)}`, DOCTOR)).valid).toBe(false);
  });

  it("reports a key registered without proof of possession", async () => {
    chainWith(goodSig, { pop: false });
    expect((await verifyRoundInBrowser(`0x${"cd".repeat(32)}`, DOCTOR)).possessionProven).toBe(false);
  });
});

describe("constants shared with the contract", () => {
  it("lists statuses in the contract's order", () => {
    expect(STATUS_NAMES).toEqual(["STABLE", "WATCH", "FEVER", "CRITICAL", "FLATLINE", "UNKNOWN"]);
  });

  it("links addresses and EVM transactions on the explorer", () => {
    expect(explorerAddress("qor1x")).toBe("https://explore.qore.network/address/qor1x");
    expect(explorerEvmTx("0xabc")).toBe("https://explore.qore.network/tx/0xabc");
  });
});
