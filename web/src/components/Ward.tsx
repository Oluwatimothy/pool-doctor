import { Status, type Diagnosis } from "../lib/engine";
import { tokenMeta } from "../lib/tokens";
import { deviation, num, STATUS_LABEL, STATUS_TONE } from "../lib/format";
import type { LedgerState } from "../lib/chain";
import { Ecg } from "./Ecg";

const ORDER = [Status.CRITICAL, Status.FEVER, Status.WATCH, Status.STABLE, Status.UNKNOWN, Status.FLATLINE];

export function Ward({
  dx,
  counts,
  ledger,
  onOpen,
  loading,
}: {
  dx: Diagnosis[];
  counts: Map<Status, number>;
  ledger: LedgerState | null;
  onOpen: (id: number) => void;
  loading: boolean;
}) {
  const sorted = [...dx].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.pool.id - b.pool.id);
  const crit = counts.get(Status.CRITICAL) ?? 0;
  const summary = loading
    ? "Reading every pool from the chain…"
    : crit
      ? `${dx.length} beds. ${crit === 1 ? "One is" : `${crit} are`} in critical condition.`
      : `${dx.length} beds. Nobody is critical right now.`;

  return (
    <section className="section" id="ward" aria-labelledby="ward-h">
      <div className="section__head">
        <p className="eyebrow">01 · The ward</p>
        <h2 className="h2" id="ward-h">{summary}</h2>
        <div className="legend" aria-label="Status counts">
          {ORDER.filter((s) => counts.get(s)).map((s) => (
            <span key={s} className={`pill pill--${STATUS_TONE[s]}`}>
              <i />
              {STATUS_LABEL[s]} <b className="mono">{counts.get(s)}</b>
            </span>
          ))}
        </div>
      </div>

      <ol className="ward">
        {loading &&
          Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="bed bed--skeleton" aria-hidden="true">
              <div className="skel skel--sm" />
              <div className="skel skel--lg" />
              <div className="skel skel--ecg" />
              <div className="skel" />
              <div className="skel" />
            </li>
          ))}
        {sorted.map((d) => {
          const a = tokenMeta(d.pool.a).symbol;
          const b = tokenMeta(d.pool.b).symbol;
          const tone = STATUS_TONE[d.status];
          const cert = ledger?.checkups.get(d.pool.id);
          return (
            <li key={d.pool.id} className={`bed bed--${tone}`}>
              <button className="bed__btn" onClick={() => onOpen(d.pool.id)} aria-label={`Open the chart of pool ${d.pool.id}, ${a} and ${b}, ${STATUS_LABEL[d.status]}`}>
                <div className="bed__top">
                  <span className="label mono">Bed {String(d.pool.id).padStart(2, "0")}</span>
                  <span className={`pill pill--${tone}`}>
                    <i />
                    {STATUS_LABEL[d.status]}
                  </span>
                </div>
                <p className="bed__pair">
                  {a} <span className="slash">/</span> {b}
                </p>
                <Ecg status={d.status} seed={d.pool.id} className="bed__ecg" />
                <dl className="vitals">
                  <div>
                    <dt>Pool says</dt>
                    <dd className="mono">
                      {num(d.poolRate)} <small>{b}</small>
                    </dd>
                  </div>
                  <div>
                    <dt>Fair price</dt>
                    <dd className="mono">{d.fairRate === null ? "—" : <>{num(d.fairRate)} <small>{b}</small></>}</dd>
                  </div>
                  <div>
                    <dt>Deviation</dt>
                    <dd className={`mono tone-${tone}`}>
                      {d.status === Status.UNKNOWN || d.status === Status.FLATLINE ? "n/a" : deviation(d.deviationBps)}
                    </dd>
                  </div>
                  <div>
                    <dt>Depth</dt>
                    <dd className="mono">
                      {num(d.depthQor)} <small>QOR</small>
                    </dd>
                  </div>
                </dl>
                <div className="bed__foot">
                  <span className="muted">
                    {cert ? (
                      <>Certified in round <span className="mono">#{cert.round.toString()}</span></>
                    ) : (
                      "Not yet certified"
                    )}
                  </span>
                  <span className="bed__open" aria-hidden="true">Open chart →</span>
                </div>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
