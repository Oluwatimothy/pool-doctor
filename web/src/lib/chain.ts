import { createPublicClient, decodeFunctionData, defineChain, http, toBytes, type Hex } from "viem";
import { LEDGER_ABI, LEDGER_ADDRESS } from "./ledger-abi";
import type { Leg, RawPool } from "./engine";

export const CHAIN_ID = "qorechain-diana";
export const REST = (import.meta.env.VITE_QORE_REST_URL as string | undefined) ?? "/lcd";
export const EVM_RPC = (import.meta.env.VITE_QORE_EVM_RPC_URL as string | undefined) ?? "https://evm-testnet.qore.host";
export const EXPLORER = "https://explore.qore.network";
export const LEDGER_DEPLOY_BLOCK = 10_870_897n;

export const explorerTx = (hash: string) => `${EXPLORER}/tx/${hash.replace(/^0x/, "").toUpperCase()}`;
export const explorerEvmTx = (hash: string) => `${EXPLORER}/tx/${hash}`;

const nativeCache = new Map<string, string>();
/** The explorer indexes transactions by their native (Cosmos) hash; find it for an EVM 0x hash. */
export async function nativeHash(h: string): Promise<string> {
  if (!h.startsWith("0x")) return h.toUpperCase();
  const hit = nativeCache.get(h.toLowerCase());
  if (hit) return hit;
  try {
    const q = encodeURIComponent(`ethereum_tx.ethereumTxHash='${h.toLowerCase()}'`);
    const res = await fetch(`${REST}/cosmos/tx/v1beta1/txs?query=${q}&limit=1`);
    const t = ((await res.json()) as { tx_responses?: { txhash: string }[] }).tx_responses?.[0]?.txhash;
    if (t) {
      nativeCache.set(h.toLowerCase(), t);
      return t;
    }
  } catch {
    /* fall back to the 0x hash */
  }
  return h;
}
export const explorerAddress = (addr: string) => `${EXPLORER}/address/${addr}`;

const diana = defineChain({
  id: 9800,
  name: "QoreChain diana",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [EVM_RPC] } },
});
export const evm = createPublicClient({ chain: diana, transport: http(EVM_RPC) });

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${REST}${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function fetchPools(): Promise<RawPool[]> {
  return (await getJson<{ pools: RawPool[] }>("/qorechain/amm/v1/pools")).pools;
}

export async function fetchHeight(): Promise<{ height: bigint; time: string }> {
  const b = await getJson<{ block: { header: { height: string; time: string } } }>(
    "/cosmos/base/tendermint/v1beta1/blocks/latest",
  );
  return { height: BigInt(b.block.header.height), time: b.block.header.time };
}

export async function fetchBalances(address: string): Promise<Map<string, bigint>> {
  const b = await getJson<{ balances: { denom: string; amount: string }[] }>(`/cosmos/bank/v1beta1/balances/${address}`);
  return new Map(b.balances.map((x) => [x.denom, BigInt(x.amount)]));
}

/** The chain's own quote for one swap (the AMM module's numbers, not ours). */
export async function chainQuote(poolId: number, denomIn: string, amountIn: bigint) {
  const q = await getJson<{ amount_out: string; fee: string; impact_bps: number }>(
    `/qorechain/amm/v1/quote/exact_in?pool_id=${poolId}&denom_in=${encodeURIComponent(denomIn)}&amount_in=${amountIn}`,
  );
  return { amountOut: BigInt(q.amount_out), fee: BigInt(q.fee), impactBps: Number(q.impact_bps) };
}

/** Re-check every leg with the chain's quote engine, chaining the guaranteed amounts. */
export async function verifyLegsWithChain(legs: Leg[]): Promise<{ ok: boolean; quotes: { amountOut: bigint; impactBps: number }[] }> {
  const quotes: { amountOut: bigint; impactBps: number }[] = [];
  let ok = true;
  for (const l of legs) {
    const q = await chainQuote(l.poolId, l.denomIn, l.amountIn);
    quotes.push(q);
    if (q.amountOut < l.minOut || q.impactBps >= 500) ok = false;
  }
  return { ok, quotes };
}

// ---------------------------------------------------------------- QoreX

interface QorexNative {
  capabilities?: string[];
  enable(chainId: string): Promise<void>;
  getKey(chainId: string): Promise<{ bech32Address: string; algo: string; name?: string }>;
  signAndBroadcast(req: {
    chainId: string;
    messages: { typeUrl: string; value: Uint8Array }[];
    memo?: string;
    gasLimit?: number;
  }): Promise<{ txHash: string; code: number; height?: number; shield?: string; rawLog?: string }>;
}

declare global {
  interface Window {
    qorex?: { native?: QorexNative };
  }
}

export const qorexNative = (): QorexNative | undefined => window.qorex?.native;

export async function connectQorex(): Promise<{ address: string; name?: string }> {
  const q = qorexNative();
  if (!q) throw new Error("QoreX is not installed in this browser.");
  if (q.capabilities && !q.capabilities.includes("signAndBroadcast")) {
    throw new Error("This QoreX build cannot send transactions. Please update QoreX.");
  }
  try {
    await q.enable(CHAIN_ID);
    const key = await q.getKey(CHAIN_ID);
    return { address: key.bech32Address, name: key.name };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/does not match|active network|vladi/i.test(m)) {
      throw new Error(
        "QoreX is on mainnet. Switch it to testnet: click the version number at the bottom of QoreX 7 times, then “Switch to testnet (diana)”.",
      );
    }
    throw e;
  }
}

/** One hybrid-signed transaction with every leg: if any leg falls short of its minOut, nothing happens. */
export async function treatWithQorex(sender: string, legs: Leg[], poolId: number) {
  const q = qorexNative();
  if (!q) throw new Error("QoreX is not installed.");
  // The SDK is large; load it only when someone actually treats a pool.
  const { qorechainTypes } = await import("@qorechain/sdk");
  const { MsgSwapExactIn } = qorechainTypes.amm;
  const messages = legs.map((l) => ({
    typeUrl: "/qorechain.amm.v1.MsgSwapExactIn",
    value: MsgSwapExactIn.encode(
      MsgSwapExactIn.fromPartial({
        sender,
        poolId: String(l.poolId),
        tokenIn: { denom: l.denomIn, amount: l.amountIn.toString() },
        denomOut: l.denomOut,
        minOut: l.minOut.toString(),
      }),
    ).finish(),
  }));
  return q.signAndBroadcast({
    chainId: CHAIN_ID,
    messages,
    memo: `Pool Doctor: treat pool ${poolId}`,
    gasLimit: 250_000 + legs.length * 200_000,
  });
}

export async function waitForTx(hash: string, tries = 20): Promise<{ code: number; height: string; rawLog?: string } | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await getJson<{ tx_response: { code: number; height: string; raw_log?: string } }>(`/cosmos/tx/v1beta1/txs/${hash}`);
      return { code: r.tx_response.code, height: r.tx_response.height, rawLog: r.tx_response.raw_log };
    } catch {
      await new Promise((res) => setTimeout(res, 1500));
    }
  }
  return null;
}

// ---------------------------------------------------------------- ledger

export interface LedgerCheckup {
  poolId: number;
  status: number;
  deviationBps: bigint;
  round: bigint;
  height: bigint;
  issuedAt: bigint;
}

export interface LedgerState {
  doctor: Hex;
  lastRound: bigint;
  checkups: Map<number, LedgerCheckup>;
}

export async function readLedger(): Promise<LedgerState> {
  const base = { address: LEDGER_ADDRESS, abi: LEDGER_ABI } as const;
  const [doctor, lastRound, ids] = await Promise.all([
    evm.readContract({ ...base, functionName: "doctor" }),
    evm.readContract({ ...base, functionName: "lastRound" }),
    evm.readContract({ ...base, functionName: "knownPools" }),
  ]);
  const rows = await Promise.all(
    (ids as readonly number[]).map((id) => evm.readContract({ ...base, functionName: "checkup", args: [id] })),
  );
  const checkups = new Map<number, LedgerCheckup>();
  (ids as readonly number[]).forEach((id, i) => {
    const c = rows[i] as { status: number; deviationBps: bigint; round: bigint; height: bigint; issuedAt: bigint };
    checkups.set(Number(id), { poolId: Number(id), ...c });
  });
  return { doctor: doctor as Hex, lastRound: lastRound as bigint, checkups };
}

export interface RoundEvent {
  round: bigint;
  height: bigint;
  pools: bigint;
  txHash: Hex;
  blockNumber: bigint;
}

/** RoundCertified events, newest first, scanning back from the head in 9,000-block pages. */
export async function readRounds(limit = 8): Promise<RoundEvent[]> {
  const head = await evm.getBlockNumber();
  const event = LEDGER_ABI.find((x) => x.type === "event" && x.name === "RoundCertified")!;
  const out: RoundEvent[] = [];
  for (let to = head; to >= LEDGER_DEPLOY_BLOCK && out.length < limit; to -= 9_000n) {
    const from = to - 8_999n > LEDGER_DEPLOY_BLOCK ? to - 8_999n : LEDGER_DEPLOY_BLOCK;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const logs = await evm.getLogs({ address: LEDGER_ADDRESS, event: event as any, fromBlock: from, toBlock: to });
    for (const l of logs.reverse()) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const a = (l as any).args as { round: bigint; height: bigint; pools: bigint };
      out.push({ round: a.round, height: a.height, pools: a.pools, txHash: l.transactionHash!, blockNumber: l.blockNumber! });
    }
    if (from === LEDGER_DEPLOY_BLOCK) break;
  }
  return out.slice(0, limit);
}

export interface VerifiedRound {
  text: string;
  signedBytes: Hex;
  signatureBytes: number;
  publicKeyBytes: number;
  keyFingerprint: string;
  possessionProven: boolean;
  valid: boolean;
  ms: number;
}

/**
 * Re-verify a certified round entirely in this browser: take the signature out of the
 * transaction's calldata, fetch the doctor's ML-DSA-87 key from the chain's key registry,
 * rebuild the signed bytes with the contract, and run ML-DSA-87 verification locally.
 */
export async function verifyRoundInBrowser(txHash: Hex, doctor: Hex): Promise<VerifiedRound> {
  const tx = await evm.getTransaction({ hash: txHash });
  const { args } = decodeFunctionData({ abi: LEDGER_ABI, data: tx.input });
  const [round, height, ids, statuses, devs, sig] = args as unknown as [bigint, bigint, number[], number[], bigint[], Hex];
  const [signedBytes, text, status] = await Promise.all([
    evm.readContract({ address: LEDGER_ADDRESS, abi: LEDGER_ABI, functionName: "signedBytes", args: [round, height, ids, statuses, devs] }),
    evm.readContract({ address: LEDGER_ADDRESS, abi: LEDGER_ABI, functionName: "roundText", args: [round, height, ids, statuses, devs] }),
    evm.readContract({
      address: "0x0000000000000000000000000000000000000a02",
      abi: [
        {
          type: "function",
          name: "pqcKeyStatus",
          stateMutability: "view",
          inputs: [{ name: "account", type: "address" }],
          outputs: [
            { name: "registered", type: "bool" },
            { name: "algorithmId", type: "uint8" },
            { name: "pubkey", type: "bytes" },
            { name: "possessionProven", type: "bool" },
          ],
        },
      ] as const,
      functionName: "pqcKeyStatus",
      args: [doctor],
    }),
  ]);
  const [, , pubkey, pop] = status as readonly [boolean, number, Hex, boolean];
  const pk = toBytes(pubkey);
  const msg = toBytes(signedBytes as Hex);
  const sg = toBytes(sig);
  const { pqcVerify } = await import("@qorechain/sdk");
  const t0 = performance.now();
  const valid = pqcVerify(pk, msg, sg);
  const ms = performance.now() - t0;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(pk)));
  const fp = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return {
    text: new TextDecoder().decode(toBytes(text as Hex)),
    signedBytes: signedBytes as Hex,
    signatureBytes: sg.length,
    publicKeyBytes: pk.length,
    keyFingerprint: fp.match(/.{4}/g)!.join(" "),
    possessionProven: pop,
    valid,
    ms,
  };
}
