/**
 * Pool Doctor's diagnosis engine. Pure functions, no I/O: the web app and the
 * doctor's rounds script run exactly the same code.
 *
 * 1. Consensus. Every pool is one observation of a relative price:
 *      log P(a) - log P(b) = log(rate),   rate = reserve_b / reserve_a (whole tokens).
 *    With QOR as the anchor (log P = 0) we fit one log-price per token by
 *    *weighted least absolute deviations*. L1 is robust: a single broken pool
 *    cannot drag the consensus, it just ends up with a large residual. The
 *    optimum of an L1 fit on a graph lies on a spanning tree, and these graphs
 *    are tiny, so we enumerate every spanning tree and keep the best: exact,
 *    deterministic, no solver. Weights are each pool's depth (its smaller side,
 *    valued in QOR), refined twice, so dust pools carry almost no vote.
 *
 * 2. Diagnosis. A pool's deviation is its price against the consensus price.
 *    Dust pools are FLATLINE (their price means nothing); pools that are a
 *    bridge in the graph of healthy-depth pools have no second opinion and are
 *    UNKNOWN rather than guessed at.
 *
 * 3. Prescription. For a sick pool we size the swap that moves it to the
 *    consensus price, capped below the chain's 5 % price-impact rule, and route
 *    it as a cycle that starts and ends in QOR through healthy pools: one
 *    atomic transaction whose last leg must return more QOR than went in.
 */

export const QOR = "uqor";

/** The chain's AMM rules (GET /qorechain/amm/v1/params, read 27 Nov 2026). */
export const AMM_FEE_BPS = 30;
export const MAX_IMPACT_BPS = 500;
/** We stay under the cap with margin: the chain refuses a swap above 5 %. */
export const SAFE_IMPACT_BPS = 450;

export enum Status {
  STABLE = 0,
  WATCH = 1,
  FEVER = 2,
  CRITICAL = 3,
  FLATLINE = 4,
  UNKNOWN = 5,
}
export const STATUS_NAMES = ["STABLE", "WATCH", "FEVER", "CRITICAL", "FLATLINE", "UNKNOWN"] as const;

export interface TokenMeta {
  denom: string;
  symbol: string;
  decimals: number;
}

export interface RawPool {
  id: string;
  pool_type?: string;
  token_a: string;
  token_b: string;
  reserve_a: string;
  reserve_b: string;
  lp_supply?: string;
}

export interface Pool {
  id: number;
  a: string;
  b: string;
  ra: bigint; // base units
  rb: bigint;
}

export interface Fit {
  /** log price in QOR per whole token, for every token reachable from QOR. */
  logPrice: Map<string, number>;
  /** Pools whose observation the fit used as exact (the chosen spanning tree). */
  tree: Set<number>;
  /** Depth weight used for every pool, in QOR. */
  depthQor: Map<number, number>;
}

export interface Diagnosis {
  pool: Pool;
  status: Status;
  /** Pool price of A in B, whole tokens. */
  poolRate: number;
  /** Consensus price of A in B (null when no consensus exists). */
  fairRate: number | null;
  /** (pool / fair - 1) in basis points; + means the pool overprices token A. */
  deviationBps: number;
  /** Clamped to int64 for the on-chain certificate. */
  deviationBpsInt: bigint;
  /** Smaller side of the pool valued in QOR (whole QOR). */
  depthQor: number;
  /** True when other healthy pools give an independent second opinion. */
  secondOpinion: boolean;
  /** Short explanation for humans. */
  note: string;
}

export interface Leg {
  poolId: number;
  denomIn: string;
  denomOut: string;
  amountIn: bigint;
  expectedOut: bigint;
  /** minOut set on the message. */
  minOut: bigint;
  impactBps: number;
}

export interface Prescription {
  poolId: number;
  /** Token sold into the sick pool. */
  sell: string;
  /** Legs in order; the first spends QOR, the last returns QOR. */
  legs: Leg[];
  qorIn: bigint;
  qorOutExpected: bigint;
  /** Final leg's minOut: the transaction fails unless it returns at least this. */
  qorOutMin: bigint;
  /** Deviation left after this dose, if fully executed (bps). */
  deviationAfterBps: number;
  /** Fraction of the full cure this dose delivers, 0..1. */
  doseOfCure: number;
}

// ---------------------------------------------------------------- parsing

export function parsePools(raw: RawPool[]): Pool[] {
  return raw
    .map((p) => ({ id: Number(p.id), a: p.token_a, b: p.token_b, ra: BigInt(p.reserve_a), rb: BigInt(p.reserve_b) }))
    .filter((p) => p.ra > 0n && p.rb > 0n)
    .sort((x, y) => x.id - y.id);
}

const toWhole = (v: bigint, decimals: number): number => Number(v) / 10 ** decimals;

export function poolRate(p: Pool, meta: (d: string) => TokenMeta): number {
  return toWhole(p.rb, meta(p.b).decimals) / toWhole(p.ra, meta(p.a).decimals);
}

// ---------------------------------------------------------------- consensus fit

/** Every way to pick `k` items of `n` (indices), in lexicographic order. */
function* combinations(n: number, k: number): Generator<number[]> {
  const idx = Array.from({ length: k }, (_, i) => i);
  if (k > n) return;
  for (;;) {
    yield idx.slice();
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i--;
    if (i < 0) return;
    idx[i]++;
    for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
  }
}

/** Nodes reachable from QOR through pools. */
function componentOfQor(pools: Pool[]): Set<string> {
  const seen = new Set([QOR]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of pools) {
      if (seen.has(p.a) !== seen.has(p.b)) {
        seen.add(p.a);
        seen.add(p.b);
        grew = true;
      }
    }
  }
  return seen;
}

/** Log prices implied by a spanning tree, anchored at QOR = 0. */
function solveTree(nodes: string[], edges: Pool[], logRate: Map<number, number>): Map<string, number> | null {
  const lp = new Map<string, number>([[QOR, 0]]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of edges) {
      const r = logRate.get(e.id)!;
      if (lp.has(e.a) && !lp.has(e.b)) {
        lp.set(e.b, lp.get(e.a)! - r);
        grew = true;
      } else if (lp.has(e.b) && !lp.has(e.a)) {
        lp.set(e.a, lp.get(e.b)! + r);
        grew = true;
      }
    }
  }
  return nodes.every((n) => lp.has(n)) ? lp : null;
}

/**
 * Weighted L1 fit of one log-price per token. Exact for graphs with up to a few
 * thousand spanning-tree candidates; above that it falls back to a greedy
 * maximum-weight spanning tree (still robust, no longer provably optimal).
 */
export function fitConsensus(pools: Pool[], meta: (d: string) => TokenMeta): Fit {
  const comp = componentOfQor(pools);
  const edges = pools.filter((p) => comp.has(p.a) && comp.has(p.b) && p.a !== p.b);
  const nodes = [...comp];
  const logRate = new Map(edges.map((p) => [p.id, Math.log(poolRate(p, meta))]));

  // Initial weights: for each side, the pool's share of that token's largest reserve.
  const maxReserve = new Map<string, number>();
  for (const p of edges) {
    for (const [d, r] of [[p.a, p.ra], [p.b, p.rb]] as const) {
      const w = toWhole(r, meta(d).decimals);
      maxReserve.set(d, Math.max(maxReserve.get(d) ?? 0, w));
    }
  }
  let weight = new Map(
    edges.map((p) => [
      p.id,
      Math.min(
        toWhole(p.ra, meta(p.a).decimals) / maxReserve.get(p.a)!,
        toWhole(p.rb, meta(p.b).decimals) / maxReserve.get(p.b)!,
      ),
    ]),
  );

  let best: { lp: Map<string, number>; tree: Set<number> } | null = null;
  for (let iter = 0; iter < 3; iter++) {
    best = bestTree(nodes, edges, logRate, weight) ?? best;
    if (!best) break;
    // Refine: weight = depth of the pool's smaller side, valued in QOR at the fitted prices.
    weight = new Map(edges.map((p) => [p.id, depthInQor(p, best!.lp, meta)]));
  }
  const lp = best?.lp ?? new Map([[QOR, 0]]);
  return {
    logPrice: lp,
    tree: best?.tree ?? new Set(),
    depthQor: new Map(pools.map((p) => [p.id, depthInQor(p, lp, meta)])),
  };
}

function bestTree(
  nodes: string[],
  edges: Pool[],
  logRate: Map<number, number>,
  weight: Map<number, number>,
): { lp: Map<string, number>; tree: Set<number> } | null {
  const k = nodes.length - 1;
  if (k <= 0) return { lp: new Map([[QOR, 0]]), tree: new Set() };
  const cost = (lp: Map<string, number>) =>
    edges.reduce((s, e) => s + weight.get(e.id)! * Math.abs(lp.get(e.a)! - lp.get(e.b)! - logRate.get(e.id)!), 0);

  const candidates = binom(edges.length, k);
  let best: { lp: Map<string, number>; tree: Set<number>; c: number } | null = null;
  if (candidates <= 20_000) {
    for (const pick of combinations(edges.length, k)) {
      const tree = pick.map((i) => edges[i]);
      const lp = solveTree(nodes, tree, logRate);
      if (!lp) continue; // not spanning (has a cycle)
      const c = cost(lp);
      // Ties: prefer the tree that trusts the deepest pools.
      const tw = tree.reduce((s, e) => s + weight.get(e.id)!, 0);
      if (!best || c < best.c - 1e-12 || (Math.abs(c - best.c) <= 1e-12 && tw > treeWeight(best.tree, weight))) {
        best = { lp, tree: new Set(tree.map((e) => e.id)), c };
      }
    }
  } else {
    // Kruskal on descending weight.
    const parent = new Map(nodes.map((n) => [n, n]));
    const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
    const tree: Pool[] = [];
    for (const e of [...edges].sort((x, y) => weight.get(y.id)! - weight.get(x.id)!)) {
      const ra = find(e.a);
      const rb = find(e.b);
      if (ra !== rb) {
        parent.set(ra, rb);
        tree.push(e);
      }
    }
    const lp = solveTree(nodes, tree, logRate);
    if (lp) best = { lp, tree: new Set(tree.map((e) => e.id)), c: cost(lp) };
  }
  return best;
}

const treeWeight = (tree: Set<number>, w: Map<number, number>) => [...tree].reduce((s, id) => s + w.get(id)!, 0);

function binom(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

function depthInQor(p: Pool, lp: Map<string, number>, meta: (d: string) => TokenMeta): number {
  const pa = lp.get(p.a);
  const pb = lp.get(p.b);
  if (pa === undefined || pb === undefined) return 0;
  const va = toWhole(p.ra, meta(p.a).decimals) * Math.exp(pa);
  const vb = toWhole(p.rb, meta(p.b).decimals) * Math.exp(pb);
  return Math.min(va, vb);
}

// ---------------------------------------------------------------- diagnosis

/** A pool whose smaller side is worth less than this (in QOR) is dust. */
export const FLATLINE_DEPTH_QOR = 1;

export function classify(absBps: number): Status {
  if (absBps < 100) return Status.STABLE;
  if (absBps < 500) return Status.WATCH;
  if (absBps < 2500) return Status.FEVER;
  return Status.CRITICAL;
}

const INT64_MAX = 9_223_372_036_854_775_807n;

export function diagnose(pools: Pool[], meta: (d: string) => TokenMeta, fit = fitConsensus(pools, meta)): Diagnosis[] {
  // Second opinions only count from pools with real depth.
  const live = pools.filter((p) => (fit.depthQor.get(p.id) ?? 0) >= FLATLINE_DEPTH_QOR);
  return pools.map((pool) => {
    const rate = poolRate(pool, meta);
    const la = fit.logPrice.get(pool.a);
    const lb = fit.logPrice.get(pool.b);
    const depth = fit.depthQor.get(pool.id) ?? 0;
    const fair = la !== undefined && lb !== undefined ? Math.exp(la - lb) : null;
    const dev = fair ? (rate / fair - 1) * 10_000 : 0;
    const devInt = BigInt(Math.max(-10_000, Math.min(Number(INT64_MAX), Math.round(dev))));
    const second = fair !== null && isInCycle(pool, live);

    let status: Status;
    let note: string;
    if (fair === null) {
      status = Status.UNKNOWN;
      note = "Not connected to QOR through any pool, so it has no price to compare against.";
    } else if (depth < FLATLINE_DEPTH_QOR) {
      status = Status.FLATLINE;
      note = `One side is worth under ${FLATLINE_DEPTH_QOR} QOR. Any price this pool shows is noise.`;
    } else if (!second) {
      status = Status.UNKNOWN;
      note = "The only pool for this pair. No second opinion exists, so the Doctor will not guess.";
    } else {
      status = classify(Math.abs(dev));
      note =
        status === Status.STABLE
          ? "Agrees with the rest of the market."
          : `${dev > 0 ? "Overprices" : "Underprices"} its first token against the consensus of the other pools.`;
    }
    return {
      pool,
      status,
      poolRate: rate,
      fairRate: fair,
      deviationBps: dev,
      deviationBpsInt: devInt > INT64_MAX ? INT64_MAX : devInt,
      depthQor: depth,
      secondOpinion: second,
      note,
    };
  });
}

/** True when `pool` lies on a cycle of `graph` (removing it keeps its ends connected). */
export function isInCycle(pool: Pool, graph: Pool[]): boolean {
  const others = graph.filter((p) => p.id !== pool.id);
  const seen = new Set([pool.a]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of others) {
      if (seen.has(p.a) !== seen.has(p.b)) {
        seen.add(p.a);
        seen.add(p.b);
        grew = true;
      }
    }
  }
  return seen.has(pool.b);
}

// ---------------------------------------------------------------- swap math (constant product, fee on input)

export function amountOut(p: Pool, denomIn: string, amountIn: bigint): bigint {
  const [rin, rout] = denomIn === p.a ? [p.ra, p.rb] : [p.rb, p.ra];
  const inAfterFee = (amountIn * BigInt(10_000 - AMM_FEE_BPS)) / 10_000n;
  return (rout * inAfterFee) / (rin + inAfterFee);
}

/** Price impact of a swap, in bps of the pool's price (1 - execution price / spot price). */
export function impactBps(p: Pool, denomIn: string, amountIn: bigint): number {
  const rin = Number(denomIn === p.a ? p.ra : p.rb);
  const x = Number(amountIn) * (1 - AMM_FEE_BPS / 10_000);
  return (x / (rin + x)) * 10_000;
}

/** Largest input that keeps impact at or under `capBps`. */
export function maxInputForImpact(p: Pool, denomIn: string, capBps = SAFE_IMPACT_BPS): bigint {
  const rin = Number(denomIn === p.a ? p.ra : p.rb);
  const c = capBps / 10_000;
  const x = (c * rin) / (1 - c) / (1 - AMM_FEE_BPS / 10_000);
  return BigInt(Math.floor(x));
}

function applySwap(p: Pool, denomIn: string, amountIn: bigint): Pool {
  const out = amountOut(p, denomIn, amountIn);
  // The protocol share of the fee leaves the pool; the LP share stays. Close enough for planning.
  return denomIn === p.a ? { ...p, ra: p.ra + amountIn, rb: p.rb - out } : { ...p, ra: p.ra - out, rb: p.rb + amountIn };
}

/** Input of `denomIn` that moves the pool's price to `fairRate` (B per A, whole tokens). */
export function inputToReachFair(p: Pool, denomIn: string, fairRate: number, meta: (d: string) => TokenMeta): bigint {
  // Target ratio in base units: rb/ra = fair * 10^(decB - decA).
  const t = fairRate * 10 ** (meta(p.b).decimals - meta(p.a).decimals);
  const k = Number(p.ra) * Number(p.rb);
  const raTarget = Math.sqrt(k / t);
  const rbTarget = Math.sqrt(k * t);
  const eff = denomIn === p.a ? raTarget - Number(p.ra) : rbTarget - Number(p.rb);
  if (!(eff > 0)) return 0n;
  return BigInt(Math.floor(eff / (1 - AMM_FEE_BPS / 10_000)));
}

// ---------------------------------------------------------------- prescription

/** Cheapest path of healthy pools between two tokens (fewest hops, then deepest). */
export function route(from: string, to: string, pools: Pool[], avoid: number, depth: Map<number, number>): Pool[] | null {
  if (from === to) return [];
  const usable = pools.filter((p) => p.id !== avoid && (depth.get(p.id) ?? 0) >= FLATLINE_DEPTH_QOR);
  let frontier: { at: string; path: Pool[] }[] = [{ at: from, path: [] }];
  const seen = new Set([from]);
  for (let hop = 0; hop < 4 && frontier.length; hop++) {
    const next: typeof frontier = [];
    const found: Pool[][] = [];
    for (const f of frontier) {
      for (const p of usable) {
        const other = p.a === f.at ? p.b : p.b === f.at ? p.a : null;
        if (!other || seen.has(other)) continue;
        const path = [...f.path, p];
        if (other === to) found.push(path);
        else next.push({ at: other, path });
      }
    }
    if (found.length) {
      const minDepth = (path: Pool[]) => Math.min(...path.map((p) => depth.get(p.id) ?? 0));
      return found.sort((x, y) => minDepth(y) - minDepth(x))[0];
    }
    next.forEach((n) => seen.add(n.at));
    frontier = next;
  }
  return null;
}

/** Why a simulated route could not run. */
export type SimFailure = "zero" | "impact";

/** Simulate a chain of swaps from `amountIn` of `start`. */
export function simulateDetailed(
  path: Pool[],
  start: string,
  amountIn: bigint,
  slippageBps: number,
): { legs: Leg[] } | { fail: SimFailure } {
  const legs: Leg[] = [];
  let denom = start;
  let amount = amountIn;
  for (const p of path) {
    const out = amountOut(p, denom, amount);
    const imp = impactBps(p, denom, amount);
    if (imp > SAFE_IMPACT_BPS) return { fail: "impact" };
    if (out <= 0n) return { fail: "zero" };
    const denomOut = denom === p.a ? p.b : p.a;
    legs.push({
      poolId: p.id,
      denomIn: denom,
      denomOut,
      amountIn: amount,
      expectedOut: out,
      minOut: (out * BigInt(10_000 - slippageBps)) / 10_000n,
      impactBps: imp,
    });
    denom = denomOut;
    // The next leg spends only what this leg is guaranteed to return.
    amount = (out * BigInt(10_000 - slippageBps)) / 10_000n;
    if (amount <= 0n) return { fail: "zero" };
  }
  return { legs };
}

export function simulate(path: Pool[], start: string, amountIn: bigint, slippageBps: number): Leg[] | null {
  const r = simulateDetailed(path, start, amountIn, slippageBps);
  return "legs" in r ? r.legs : null;
}

/**
 * Plan the treatment of one pool: buy the cheap side with QOR through healthy
 * pools, sell it into the sick pool, bring the proceeds back to QOR. `dose` is
 * the share (0..1] of the largest safe treatment.
 */
export function prescribe(
  d: Diagnosis,
  pools: Pool[],
  fit: Fit,
  meta: (x: string) => TokenMeta,
  opts: { dose?: number; slippageBps?: number } = {},
): Prescription | null {
  const slippage = opts.slippageBps ?? 50;
  const dose = Math.min(1, Math.max(0.01, opts.dose ?? 1));
  if (d.fairRate === null || d.status === Status.STABLE || d.status === Status.FLATLINE || d.status === Status.UNKNOWN) {
    return null;
  }
  const p = d.pool;
  // Pool overprices A (gives too much B per A): sell A into it. Otherwise sell B.
  const sell = d.deviationBps > 0 ? p.a : p.b;
  const get = sell === p.a ? p.b : p.a;

  const toCure = inputToReachFair(p, sell, d.fairRate, meta);
  const cap = maxInputForImpact(p, sell);
  let target = (BigInt(Math.floor(Number(toCure < cap ? toCure : cap) * dose)) * 1n) || 1n;

  const inPath = route(QOR, sell, pools, p.id, fit.depthQor);
  const outPath = route(get, QOR, pools, p.id, fit.depthQor);
  if (!inPath || !outPath) return null;

  // Find the QOR input that buys `target` of the sell-token through inPath (binary search, monotone).
  const buyQor = (want: bigint): bigint | null => {
    if (inPath.length === 0) return want;
    const got = (qor: bigint) => {
      const r = simulateDetailed(inPath, QOR, qor, slippage);
      return "legs" in r ? r.legs[r.legs.length - 1].minOut : r.fail;
    };
    let hi = 1_000n; // 0.001 QOR
    for (let i = 0; i < 80; i++) {
      const g = got(hi);
      if (g === "impact") return null; // the inbound pools cannot supply this much within the cap
      if (g !== "zero" && g >= want) break;
      hi *= 2n;
    }
    let lo = 1n;
    for (let i = 0; i < 200 && lo < hi; i++) {
      const mid = (lo + hi) / 2n;
      const g = got(mid);
      if (g !== "zero" && g !== "impact" && g >= want) hi = mid;
      else lo = mid + 1n;
    }
    return hi;
  };

  // Shrink the dose until every leg fits under the cap.
  for (let attempt = 0; attempt < 40 && target > 0n; attempt++) {
    const qorIn = buyQor(target);
    if (qorIn !== null) {
      const path = [...inPath, p, ...outPath];
      const legs = simulate(path, QOR, qorIn, slippage);
      if (legs) {
        const last = legs[legs.length - 1];
        const sickLeg = legs[inPath.length];
        const after = applySwap(p, sell, sickLeg.amountIn);
        const afterDev = (poolRate(after, meta) / d.fairRate - 1) * 10_000;
        return {
          poolId: p.id,
          sell,
          legs,
          qorIn,
          qorOutExpected: last.expectedOut,
          // Never accept a loss: the last leg must return at least what went in.
          qorOutMin: last.minOut > qorIn ? last.minOut : qorIn + 1n,
          deviationAfterBps: afterDev,
          doseOfCure: toCure > 0n ? Math.min(1, Number(sickLeg.amountIn) / Number(toCure)) : 1,
        };
      }
    }
    target = (target * 9n) / 10n;
  }
  return null;
}

// ---------------------------------------------------------------- the round the doctor signs

export interface RoundEntry {
  poolId: number;
  status: Status;
  deviationBps: bigint;
}

/** Exactly `PoolDoctorLedger.roundText`. Keep both in step: the contract checks the bytes. */
export function roundText(round: bigint, height: bigint, entries: RoundEntry[]): string {
  let t = `pool-doctor/v1 round ${round} height ${height}`;
  for (const e of entries) t += `\npool ${e.poolId} ${STATUS_NAMES[e.status]} ${e.deviationBps}`;
  return t;
}

/** QoreSign message-signing-v1: the bytes the ML-DSA-87 key signs. */
export function signedMessage(chainId: string, data: string): Uint8Array {
  return new TextEncoder().encode(`qorechain-msg-v1|${chainId}|${data}`);
}
