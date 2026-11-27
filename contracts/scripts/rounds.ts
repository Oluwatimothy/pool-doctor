/**
 * rounds.ts - the Pool Doctor's rounds.
 *
 *   1. read every native AMM pool and the current block height,
 *   2. diagnose them with the same engine the web app runs,
 *   3. sign the whole round once with the doctor's ML-DSA-87 key (QoreSign message-signing-v1),
 *   4. check, against the deployed contract, that it rebuilds exactly the bytes we signed,
 *   5. open an EVM window scoped to the ledger only (1 tx, ~100 blocks), and
 *   6. relay the round to PoolDoctorLedger.certify, which re-verifies the signature on chain.
 *
 * Usage: npm run rounds            (sign and record a round)
 *        npm run rounds -- --dry   (everything except the two transactions)
 */
import { StargateClient } from "@cosmjs/stargate";
import {
  EthNativeSigner,
  deriveUnifiedAccount,
  getNetwork,
  openEvmWindowMsg,
  pqcSign,
  pqcVerify,
} from "@qorechain/sdk";
import { evmWindowCost } from "@qorechain/evm";
import { createPublicClient, createWalletClient, defineChain, http, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { diagnose, fitConsensus, parsePools, roundText, signedMessage, STATUS_NAMES, type RawPool } from "../../web/src/lib/engine";
import { resolveTokens, tokenMeta } from "../../web/src/lib/tokens";
import { LEDGER_ABI } from "../../web/src/lib/ledger-abi";

const DRY = process.argv.includes("--dry");
const net = getNetwork("testnet");
const REST = process.env.QORE_REST_URL?.trim() || net.endpoints.rest;
const RPC = process.env.QORE_RPC_URL?.trim() || net.endpoints.rpc;
const EVM_RPC = process.env.QORE_EVM_RPC_URL?.trim() || "https://evm-testnet.qore.host";
const LEDGER = (process.env.POOL_DOCTOR_LEDGER ?? "0xFeD2f625B8a24f70BD9C96BfAaefAF98aAbacb70") as Hex;

const diana = defineChain({
  id: 9800,
  name: "QoreChain diana",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [EVM_RPC] } },
});

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${REST}${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function accountSequence(address: string) {
  const body = await getJson<{ account?: Record<string, unknown> }>(`/cosmos/auth/v1beta1/accounts/${address}`);
  const acc = ((body.account as Record<string, unknown>)?.base_account ?? body.account ?? {}) as Record<string, string>;
  return { accountNumber: BigInt(acc.account_number ?? "0"), sequence: BigInt(acc.sequence ?? "0") };
}

async function main(): Promise<void> {
  const mnemonic = process.env.QORE_MNEMONIC?.trim();
  if (!mnemonic) throw new Error("Set QORE_MNEMONIC (the doctor's testnet mnemonic) in contracts/.env");
  const doctor = await deriveUnifiedAccount(mnemonic, 0);
  const pub = createPublicClient({ chain: diana, transport: http(EVM_RPC) });

  const onChainDoctor = (await pub.readContract({ address: LEDGER, abi: LEDGER_ABI, functionName: "doctor" })) as Hex;
  if (onChainDoctor.toLowerCase() !== doctor.evm.toLowerCase()) {
    throw new Error(`This mnemonic is ${doctor.evm}, but the ledger's doctor is ${onChainDoctor}`);
  }

  // 1. read
  const [{ pools: raw }, latest] = await Promise.all([
    getJson<{ pools: RawPool[] }>("/qorechain/amm/v1/pools"),
    getJson<{ block: { header: { height: string } } }>("/cosmos/base/tendermint/v1beta1/blocks/latest"),
  ]);
  const height = BigInt(latest.block.header.height);
  const pools = parsePools(raw);
  await resolveTokens([...new Set(pools.flatMap((p) => [p.a, p.b]))], EVM_RPC);

  // 2. diagnose
  const fit = fitConsensus(pools, tokenMeta);
  const dx = diagnose(pools, tokenMeta, fit);
  const entries = dx.map((d) => ({ poolId: d.pool.id, status: d.status, deviationBps: d.deviationBpsInt }));

  const lastRound = (await pub.readContract({ address: LEDGER, abi: LEDGER_ABI, functionName: "lastRound" })) as bigint;
  const round = lastRound + 1n;
  const text = roundText(round, height, entries);
  const message = signedMessage(net.chainId, text);
  console.log(`round ${round} at height ${height}\n${text}\n`);

  // 3. sign
  const signature = pqcSign(doctor.pqc.secretKey, message);
  if (!pqcVerify(doctor.pqc.publicKey, message, signature)) throw new Error("local ML-DSA-87 self-check failed");

  const args = [
    round,
    height,
    entries.map((e) => e.poolId),
    entries.map((e) => e.status),
    entries.map((e) => e.deviationBps),
  ] as const;

  // 4. the contract must rebuild exactly what we signed
  const contractBytes = (await pub.readContract({ address: LEDGER, abi: LEDGER_ABI, functionName: "signedBytes", args })) as Hex;
  if (contractBytes.toLowerCase() !== toHex(message).toLowerCase()) {
    throw new Error("The contract builds different bytes than the doctor signed. Refusing to relay.");
  }
  console.log(`signed ${message.length} bytes with ML-DSA-87 (${signature.length}-byte signature); contract text matches`);

  // dry-run the certify call: it runs pqcKeyStatus + pqcVerify on chain without a transaction
  const sigHex = toHex(signature);
  const gas = await pub.estimateContractGas({
    address: LEDGER,
    abi: LEDGER_ABI,
    functionName: "certify",
    args: [...args, sigHex],
    account: doctor.evm as Hex,
  });
  console.log(`on-chain verification passes in simulation (${gas} gas)`);
  if (DRY) return;

  // 5. a window that admits exactly one transaction, to the ledger only
  const gasLimit = (gas * 13n) / 10n;
  const maxFeePerGas = 250_000_000_000n;
  const maxValue = evmWindowCost({ gas: gasLimit, maxFeePerGas });
  const { accountNumber, sequence } = await accountSequence(doctor.cosmos);
  const signer = new EthNativeSigner(doctor, { signMode: "hybrid", rest: REST });
  const transport = await StargateClient.connect(RPC);
  try {
    const res = await signer.signAndBroadcast(transport, {
      chainId: net.chainId,
      accountNumber,
      sequence,
      fee: { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" },
      messages: [openEvmWindowMsg({ sender: doctor.cosmos, blocks: 100, maxTxs: 1, maxValue, allowedTargets: [LEDGER] })],
    });
    console.log(`window (1 tx, ledger only, hybrid-signed): ${res.transactionHash}`);
  } finally {
    transport.disconnect();
  }
  await new Promise((r) => setTimeout(r, 6000));

  // 6. relay
  const wallet = createWalletClient({ chain: diana, transport: http(EVM_RPC), account: privateKeyToAccount(doctor.privateKey as Hex) });
  const hash = await wallet.writeContract({
    address: LEDGER,
    abi: LEDGER_ABI,
    functionName: "certify",
    args: [...args, sigHex],
    gas: gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas: 1n,
  });
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  console.log(`certified round ${round}: ${hash} (${receipt.status}, ${receipt.gasUsed} gas)`);
  for (const d of dx) console.log(`  pool ${d.pool.id}: ${STATUS_NAMES[d.status]}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
