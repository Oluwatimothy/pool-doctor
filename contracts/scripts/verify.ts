/**
 * Re-verify Pool Doctor on QoreChain testnet. Read-only: no keys, no .env, nothing is sent.
 *
 *   npm run verify
 *
 * For the deployed PoolDoctorLedger it checks, independently of the web app:
 *   1. the doctor's key in QoreChain's registry (pqcKeyStatus): registered, ML-DSA-87, proof of possession;
 *   2. every RoundCertified event: the transaction succeeded, its calldata decodes to certify(...),
 *      the contract rebuilds the signed bytes, and the ML-DSA-87 signature verifies HERE, locally;
 *   3. rounds strictly increase, and every pool's stored checkup matches the last round that named it.
 * Exits non-zero if anything does not hold.
 */
import { pqcVerify } from "@qorechain/sdk";
import { createPublicClient, decodeFunctionData, defineChain, http, toBytes, type Hex } from "viem";
import { LEDGER_ABI } from "../../web/src/lib/ledger-abi";

const EVM_RPC = process.env.QORE_EVM_RPC_URL?.trim() || "https://evm-testnet.qore.host";
const LEDGER = (process.env.POOL_DOCTOR_LEDGER ?? "0xFeD2f625B8a24f70BD9C96BfAaefAF98aAbacb70") as Hex;
const DEPLOY_BLOCK = 10_870_897n;
const PAGE = 9_000n;

const diana = defineChain({ id: 9800, name: "QoreChain diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain: diana, transport: http(EVM_RPC, { retryCount: 4 }) });
const KEY_STATUS_ABI = [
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
] as const;

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) failures++;
};

async function main() {
  const base = { address: LEDGER, abi: LEDGER_ABI } as const;
  const [doctor, chainId, lastRound] = (await Promise.all([
    pub.readContract({ ...base, functionName: "doctor" }),
    pub.readContract({ ...base, functionName: "chainId" }),
    pub.readContract({ ...base, functionName: "lastRound" }),
  ])) as [Hex, string, bigint];
  console.log(`PoolDoctorLedger ${LEDGER} on ${chainId}: doctor ${doctor}, last round ${lastRound}\n`);

  const [registered, alg, pubkey, pop] = await pub.readContract({ address: "0x0000000000000000000000000000000000000a02", abi: KEY_STATUS_ABI, functionName: "pqcKeyStatus", args: [doctor] });
  const pk = toBytes(pubkey);
  check(registered && alg === 1 && pk.length === 2592, "doctor's ML-DSA-87 key is registered (2,592 bytes)");
  check(pop, "doctor's key has proof of possession");

  const event = LEDGER_ABI.find((x) => x.type === "event" && x.name === "RoundCertified")!;
  const head = await pub.getBlockNumber();
  const logs = [];
  for (let from = DEPLOY_BLOCK; from <= head; from += PAGE) {
    const to = from + PAGE - 1n < head ? from + PAGE - 1n : head;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    logs.push(...(await pub.getLogs({ address: LEDGER, event: event as any, fromBlock: from, toBlock: to })));
  }
  console.log(`\n${logs.length} certified round(s) found\n`);
  check(logs.length > 0, "at least one round is certified");

  let prev = 0n;
  const latest = new Map<number, { round: bigint; status: number; dev: bigint; height: bigint }>();
  for (const l of logs) {
    const hash = l.transactionHash!;
    const [tx, receipt] = await Promise.all([pub.getTransaction({ hash }), pub.getTransactionReceipt({ hash })]);
    const { functionName, args } = decodeFunctionData({ abi: LEDGER_ABI, data: tx.input });
    const [round, height, ids, statuses, devs, sig] = args as unknown as [bigint, bigint, number[], number[], bigint[], Hex];
    console.log(`round ${round} at height ${height}: ${ids.length} pools, tx ${hash}`);
    check(receipt.status === "success" && functionName === "certify", "  transaction succeeded and called certify");
    const signed = (await pub.readContract({ ...base, functionName: "signedBytes", args: [round, height, ids, statuses, devs] })) as Hex;
    const s = toBytes(sig);
    check(s.length === 4627, "  signature is 4,627 bytes (ML-DSA-87)");
    check(pqcVerify(pk, toBytes(signed), s), "  ML-DSA-87 signature verifies locally against the registered key");
    check(round > prev, "  round number increases");
    prev = round;
    ids.forEach((id, i) => latest.set(Number(id), { round, status: statuses[i], dev: devs[i], height }));
  }

  check(prev === lastRound, `ledger's lastRound (${lastRound}) is the newest certified round`);
  let match = 0;
  for (const [id, want] of latest) {
    const c = (await pub.readContract({ ...base, functionName: "checkup", args: [id] })) as { status: number; deviationBps: bigint; round: bigint; height: bigint };
    if (c.round === want.round && c.status === want.status && c.deviationBps === want.dev && c.height === want.height) match++;
  }
  check(match === latest.size, `every pool's stored checkup matches its last signed round (${match}/${latest.size})`);

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed.");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
