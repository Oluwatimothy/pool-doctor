import { parsePools, fitConsensus, diagnose, prescribe, STATUS_NAMES, type RawPool } from "../src/lib/engine";
import { tokenMeta } from "../src/lib/tokens";
const raw = (await (await fetch("https://api-testnet.qore.host/qorechain/amm/v1/pools")).json()).pools as RawPool[];
const pools = parsePools(raw);
const fit = fitConsensus(pools, tokenMeta);
console.log("tree", [...fit.tree], "prices(QOR):", Object.fromEntries([...fit.logPrice].map(([d, l]) => [tokenMeta(d).symbol, +Math.exp(l).toPrecision(5)])));
for (const d of diagnose(pools, tokenMeta, fit)) {
  const s = (x: string) => tokenMeta(x).symbol;
  console.log(`pool ${d.pool.id} ${s(d.pool.a)}/${s(d.pool.b)} ${STATUS_NAMES[d.status].padEnd(8)} dev ${d.deviationBps.toExponential(3)} bps depth ${d.depthQor.toFixed(2)} QOR  | ${d.note}`);
  const rx = prescribe(d, pools, fit, tokenMeta);
  if (rx) console.log(`   Rx: in ${Number(rx.qorIn) / 1e6} QOR -> out ~${Number(rx.qorOutExpected) / 1e6} QOR (min ${Number(rx.qorOutMin) / 1e6}); legs ${rx.legs.map((l) => `p${l.poolId}:${s(l.denomIn)}>${s(l.denomOut)} ${l.impactBps.toFixed(0)}bps`).join(" | ")}; after ${rx.deviationAfterBps.toExponential(2)} bps; cure ${(rx.doseOfCure * 100).toFixed(1)}%`);
}
