import { useEffect, useMemo, useRef, useState } from "react";
import { prescribe, QOR, Status, type Diagnosis, type Fit, type Pool } from "../lib/engine";
import { tokenMeta } from "../lib/tokens";
import { deviation, num, STATUS_LABEL, STATUS_TONE, whole, shortHash } from "../lib/format";
import { explorerTx, treatWithQorex, verifyLegsWithChain, waitForTx, type LedgerState } from "../lib/chain";
import type { Wallet } from "../App";
import { Ecg } from "./Ecg";

type Phase =
  | { k: "idle" }
  | { k: "signing" }
  | { k: "confirming"; hash: string; shield?: string }
  | { k: "done"; hash: string; shield?: string; height: string }
  | { k: "failed"; msg: string; hash?: string };

const sym = (d: string) => tokenMeta(d).symbol;
const amt = (v: bigint, d: string) => num(whole(v, tokenMeta(d).decimals));

export function PatientChart({
  d,
  pools,
  fit,
  ledger,
  wallet,
  onConnect,
  onClose,
  onTreated,
}: {
  d: Diagnosis;
  pools: Pool[];
  fit: Fit;
  ledger: LedgerState | null;
  wallet: Wallet | null;
  onConnect: () => void;
  onClose: () => void;
  onTreated: () => Promise<void>;
}) {
  const [dose, setDose] = useState(1);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [check, setCheck] = useState<{ state: "idle" | "checking" | "ok" | "bad"; detail?: string }>({ state: "idle" });
  const panel = useRef<HTMLDivElement>(null);
  const tone = STATUS_TONE[d.status];
  const a = sym(d.pool.a);
  const b = sym(d.pool.b);
  const rx = useMemo(() => prescribe(d, pools, fit, tokenMeta, { dose }), [d, pools, fit, dose]);
  const profitable = rx ? rx.qorOutExpected > rx.qorIn : false;
  const cert = ledger?.checkups.get(d.pool.id);
  const qorBal = wallet?.balances.get(QOR) ?? 0n;
  const fee = 150_000n; // network fee headroom, uqor

  useEffect(() => {
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    document.body.classList.add("noscroll");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("noscroll");
    };
  }, [onClose]);

  // Ask the chain's own quote engine whether the plan holds, every time the plan changes.
  useEffect(() => {
    if (!rx) return;
    let live = true;
    setCheck({ state: "checking" });
    const t = setTimeout(async () => {
      try {
        const r = await verifyLegsWithChain(rx.legs);
        if (!live) return;
        const worst = Math.max(...r.quotes.map((q) => q.impactBps));
        setCheck(r.ok ? { state: "ok", detail: `largest impact ${(worst / 100).toFixed(2)}%` } : { state: "bad", detail: "the pools moved; adjust the dose" });
      } catch (e) {
        if (live) setCheck({ state: "bad", detail: e instanceof Error ? e.message : String(e) });
      }
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [rx]);

  async function treat() {
    if (!rx || !wallet) return;
    setPhase({ k: "signing" });
    try {
      const res = await treatWithQorex(wallet.address, rx.legs, d.pool.id);
      if (res.code !== 0) {
        setPhase({ k: "failed", msg: res.rawLog || `The chain refused it (code ${res.code}). Nothing moved.`, hash: res.txHash });
        return;
      }
      setPhase({ k: "confirming", hash: res.txHash, shield: res.shield });
      const r = await waitForTx(res.txHash);
      if (r && r.code === 0) {
        setPhase({ k: "done", hash: res.txHash, shield: res.shield, height: r.height });
        await onTreated();
      } else {
        setPhase({ k: "failed", msg: r?.rawLog || "Not confirmed yet. Check the explorer.", hash: res.txHash });
      }
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setPhase({ k: "failed", msg: /4001|rejected/i.test(m) ? "You declined in QoreX. Nothing was sent." : m });
    }
  }

  const reason =
    d.status === Status.STABLE
      ? "Healthy. The pool agrees with the rest of the market, so there is nothing to treat."
      : d.status === Status.FLATLINE
        ? "There is too little liquidity here for any treatment to mean something. It needs liquidity, not a trade."
        : d.status === Status.UNKNOWN
          ? "No other pool prices this pair, so there is no fair price to treat towards. The Doctor will not guess."
          : "No safe route exists right now: a leg would break the chain’s 5% price-impact rule.";

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="chart" role="dialog" aria-modal="true" aria-labelledby="chart-h" tabIndex={-1} ref={panel}>
        <div className="chart__bar">
          <span className="label mono">Chart · Bed {String(d.pool.id).padStart(2, "0")}</span>
          <button className="iconbtn" onClick={onClose} aria-label="Close chart">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        <div className={`chart__hero chart__hero--${tone}`}>
          <div>
            <h3 className="chart__pair" id="chart-h">
              {a} <span className="slash">/</span> {b}
            </h3>
            <span className={`pill pill--${tone} pill--lg`}>
              <i />
              {STATUS_LABEL[d.status]}
            </span>
          </div>
          <Ecg status={d.status} seed={d.pool.id + 11} height={84} className="chart__ecg" />
          <p className="chart__note">{d.note}</p>
        </div>

        <section className="chart__sec">
          <h4 className="label">Findings</h4>
          <dl className="findings">
            <div><dt>Pool price</dt><dd className="mono">1 {a} = {num(d.poolRate)} {b}</dd></div>
            <div><dt>Consensus price</dt><dd className="mono">{d.fairRate === null ? "none" : `1 ${a} = ${num(d.fairRate)} ${b}`}</dd></div>
            <div><dt>Deviation</dt><dd className={`mono tone-${tone}`}>{d.status === Status.UNKNOWN || d.status === Status.FLATLINE ? "n/a" : deviation(d.deviationBps)}</dd></div>
            <div><dt>Reserves</dt><dd className="mono">{amt(d.pool.ra, d.pool.a)} {a} · {amt(d.pool.rb, d.pool.b)} {b}</dd></div>
            <div><dt>Depth (smaller side)</dt><dd className="mono">{num(d.depthQor)} QOR</dd></div>
            <div><dt>Second opinion</dt><dd>{d.secondOpinion ? "Yes: other healthy pools price this pair" : "No"}</dd></div>
            <div>
              <dt>On-chain certificate</dt>
              <dd>
                {cert ? (
                  <>
                    <span className={`pill pill--${STATUS_TONE[cert.status as Status]}`}><i />{STATUS_LABEL[cert.status as Status]}</span>{" "}
                    <span className="mono muted">round #{cert.round.toString()} · height {cert.height.toLocaleString("en-US")}</span>
                  </>
                ) : (
                  <span className="muted">Not certified yet</span>
                )}
              </dd>
            </div>
          </dl>
        </section>

        <section className="chart__sec">
          <h4 className="label">Prescription</h4>
          {!rx ? (
            <p className="muted">{reason}</p>
          ) : !profitable ? (
            <p className="muted">
              This pool is off, but treating it would cost more in fees than it returns. The Doctor only prescribes treatments that
              pay for themselves.
            </p>
          ) : (
            <>
              <p className="rx__lead">
                Buy {sym(rx.sell)} where it is fairly priced, sell it into this pool where it is {d.deviationBps > 0 ? "overpriced" : "underpriced"},
                and come back to QOR. Every leg is one message in <strong>one hybrid-signed transaction</strong>.
              </p>

              <ol className="route" aria-label="Treatment route">
                {rx.legs.map((l, i) => (
                  <li key={i} className={l.poolId === d.pool.id ? "route__leg route__leg--sick" : "route__leg"}>
                    <span className="route__tok mono">{sym(l.denomIn)}</span>
                    <span className="route__pool">
                      <span className="mono">pool {l.poolId}</span>
                      <span className="muted mono">{(l.impactBps / 100).toFixed(2)}% impact</span>
                    </span>
                    {i === rx.legs.length - 1 && <span className="route__tok mono">{sym(l.denomOut)}</span>}
                  </li>
                ))}
              </ol>

              <label className="dose">
                <span className="dose__top">
                  <span className="label">Dose</span>
                  <span className="mono">{Math.round(dose * 100)}% of the largest safe dose</span>
                </span>
                <input type="range" min={0.05} max={1} step={0.05} value={dose} onChange={(e) => setDose(Number(e.target.value))} />
              </label>

              <dl className="rx">
                <div><dt>You put in</dt><dd className="mono">{amt(rx.qorIn, QOR)} QOR</dd></div>
                <div><dt>Expected back</dt><dd className="mono tone-ok">{amt(rx.qorOutExpected, QOR)} QOR</dd></div>
                <div className="rx__guard">
                  <dt>Guaranteed minimum</dt>
                  <dd>
                    <span className="mono">{amt(rx.qorOutMin, QOR)} QOR</span>
                    <small>If the chain cannot return at least this, the whole treatment is cancelled. You cannot lose QOR on the trade.</small>
                  </dd>
                </div>
                <div><dt>Pool after this dose</dt><dd className="mono">{deviation(rx.deviationAfterBps)} from fair</dd></div>
              </dl>

              <p className={`check check--${check.state}`} aria-live="polite">
                {check.state === "checking" && "Checking every leg with the chain’s own quote engine…"}
                {check.state === "ok" && <>Checked against the chain’s quote engine: every leg clears its minimum ({check.detail}).</>}
                {check.state === "bad" && <>The chain’s quote disagrees: {check.detail}.</>}
              </p>

              {phase.k === "done" ? (
                <div className="receipt">
                  <p className="receipt__title">Treatment recorded at height {Number(phase.height).toLocaleString("en-US")}.</p>
                  <p className="mono">
                    <a href={explorerTx(phase.hash)} target="_blank" rel="noreferrer">{shortHash(phase.hash, 10)}</a>
                    {phase.shield && <> · signature: <b>{phase.shield === "shielded" ? "hybrid ML-DSA-87 ✓" : phase.shield}</b></>}
                  </p>
                  <p className="muted">The ward has been re-read. Open the chart again to see how far the pool moved.</p>
                </div>
              ) : !wallet ? (
                <button className="btn btn--ink btn--lg btn--block" onClick={onConnect}>Connect QoreX to treat</button>
              ) : qorBal < rx.qorIn + fee ? (
                <p className="muted">
                  You need {amt(rx.qorIn + fee, QOR)} QOR including the network fee; this account has {amt(qorBal, QOR)}. Get test QOR from the{" "}
                  <a href="https://dashboard.qorechain.io/faucet" target="_blank" rel="noreferrer">faucet</a>.
                </p>
              ) : (
                <button className="btn btn--crit btn--lg btn--block" onClick={treat} disabled={phase.k === "signing" || phase.k === "confirming" || check.state === "bad"}>
                  {phase.k === "signing" ? "Approve in QoreX…" : phase.k === "confirming" ? "Confirming on chain…" : "Treat with QoreX"}
                </button>
              )}
              {phase.k === "failed" && (
                <p className="check check--bad" role="alert">
                  {phase.msg}
                  {phase.hash && (
                    <> <a className="mono" href={explorerTx(phase.hash)} target="_blank" rel="noreferrer">{shortHash(phase.hash, 8)}</a></>
                  )}
                </p>
              )}
              <p className="fine">
                QoreX shows every swap decoded before you approve and adds the ML-DSA-87 half of the signature. Pool Doctor never
                sees a key. Testnet tokens have no value.
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
