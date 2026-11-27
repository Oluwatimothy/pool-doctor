import { useCallback, useEffect, useMemo, useState } from "react";
import { diagnose, fitConsensus, parsePools, Status, type Diagnosis, type Fit, type Pool } from "./lib/engine";
import { resolveTokens, tokenMeta } from "./lib/tokens";
import { connectQorex, fetchBalances, fetchHeight, fetchPools, readLedger, readRounds, EVM_RPC, type LedgerState, type RoundEvent } from "./lib/chain";
import { Ecg } from "./components/Ecg";
import { Ward } from "./components/Ward";
import { PatientChart } from "./components/PatientChart";
import { Certificates } from "./components/Certificates";
import { Method } from "./components/Method";
import { ago, shortAddr } from "./lib/format";

export interface Wallet {
  address: string;
  name?: string;
  balances: Map<string, bigint>;
}

export function App(): JSX.Element {
  const [pools, setPools] = useState<Pool[] | null>(null);
  const [fit, setFit] = useState<Fit | null>(null);
  const [dx, setDx] = useState<Diagnosis[]>([]);
  const [height, setHeight] = useState<bigint | null>(null);
  const [readAt, setReadAt] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [ledger, setLedger] = useState<LedgerState | null>(null);
  const [rounds, setRounds] = useState<RoundEvent[] | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [walletErr, setWalletErr] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [, tick] = useState(0);

  const load = useCallback(async () => {
    try {
      const [raw, h] = await Promise.all([fetchPools(), fetchHeight()]);
      const ps = parsePools(raw);
      await resolveTokens([...new Set(ps.flatMap((p) => [p.a, p.b]))], EVM_RPC);
      const f = fitConsensus(ps, tokenMeta);
      setPools(ps);
      setFit(f);
      setDx(diagnose(ps, tokenMeta, f));
      setHeight(h.height);
      setReadAt(Date.now());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadLedger = useCallback(async () => {
    try {
      const [l, r] = await Promise.all([readLedger(), readRounds(6)]);
      setLedger(l);
      setRounds(r);
    } catch {
      /* the ward still works without the ledger */
    }
  }, []);

  useEffect(() => {
    void load();
    void loadLedger();
    const a = setInterval(load, 20_000);
    const b = setInterval(loadLedger, 60_000);
    const c = setInterval(() => tick((x) => x + 1), 1_000);
    return () => [a, b, c].forEach(clearInterval);
  }, [load, loadLedger]);

  const refreshWallet = useCallback(async (address: string, name?: string) => {
    setWallet({ address, name, balances: await fetchBalances(address).catch(() => new Map()) });
  }, []);

  const connect = useCallback(async () => {
    setWalletErr(null);
    try {
      const k = await connectQorex();
      await refreshWallet(k.address, k.name);
    } catch (e) {
      setWalletErr(e instanceof Error ? e.message : String(e));
    }
  }, [refreshWallet]);

  useEffect(() => {
    const onChange = () => wallet && void connect();
    window.addEventListener("qorex_keystorechange", onChange);
    return () => window.removeEventListener("qorex_keystorechange", onChange);
  }, [wallet, connect]);

  const counts = useMemo(() => {
    const c = new Map<Status, number>();
    dx.forEach((d) => c.set(d.status, (c.get(d.status) ?? 0) + 1));
    return c;
  }, [dx]);
  const worst = dx.reduce<Status>((w, d) => (d.status === Status.CRITICAL || (d.status === Status.FEVER && w !== Status.CRITICAL) ? d.status : w), Status.STABLE);
  const sick = (counts.get(Status.CRITICAL) ?? 0) + (counts.get(Status.FEVER) ?? 0) + (counts.get(Status.WATCH) ?? 0);
  const openDx = dx.find((d) => d.pool.id === open) ?? null;
  const lastIssued = ledger ? Math.max(0, ...[...ledger.checkups.values()].map((c) => Number(c.issuedAt))) : 0;

  return (
    <>
      <header className="top">
        <a className="brand" href="#top" aria-label="Pool Doctor, home">
          <span className="brand__mark" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" /></svg>
          </span>
          <span className="brand__name">Pool Doctor</span>
        </a>
        <nav className="top__nav" aria-label="Sections">
          <a href="#ward">Ward</a>
          <a href="#certificates">Certificates</a>
          <a href="#method">Method</a>
        </nav>
        <div className="top__right">
          <span className="netchip" title="Reading QoreChain testnet live">
            <i className={error ? "dot dot--err" : "dot"} />
            diana{height !== null && <span className="mono"> · #{height.toLocaleString("en-US")}</span>}
          </span>
          {wallet ? (
            <span className="walletchip mono" title={wallet.address}>{shortAddr(wallet.address)}</span>
          ) : (
            <button className="btn btn--ink" onClick={connect}>Connect QoreX</button>
          )}
        </div>
      </header>
      {walletErr && (
        <div className="banner" role="alert">
          {walletErr} <button className="linkbtn" onClick={() => setWalletErr(null)}>Dismiss</button>
        </div>
      )}

      <main id="top">
        <section className="hero">
          <div className="hero__copy">
            <p className="eyebrow">QoreChain native AMM · diana testnet</p>
            <h1 className="display">
              A clinic for QoreChain’s <em>markets.</em>
            </h1>
            <p className="lede">
              Pool Doctor examines every pool in the chain’s built-in exchange, works out what each token is really worth,
              and shows you which pools are lying. Treat a sick pool in one quantum-signed transaction, and keep what the
              cure earns.
            </p>
            <div className="hero__cta">
              <a className="btn btn--ink btn--lg" href="#ward">Open the ward</a>
              <a className="btn btn--ghost btn--lg" href="#method">How the diagnosis works</a>
            </div>
          </div>

          <aside className="monitor" aria-label="Ward monitor">
            <div className="monitor__head">
              <span className="label">Ward monitor</span>
              <span className="label mono">{readAt ? `read ${ago(readAt / 1000)}` : "reading the chain…"}</span>
            </div>
            <Ecg status={pools ? worst : Status.UNKNOWN} seed={3} height={120} className="monitor__ecg" />
            <dl className="monitor__stats">
              <div>
                <dt>Pools examined</dt>
                <dd className="mono">{pools ? pools.length : "–"}</dd>
              </div>
              <div>
                <dt>Need treatment</dt>
                <dd className={`mono ${sick ? "tone-crit" : ""}`}>{pools ? sick : "–"}</dd>
              </div>
              <div>
                <dt>Last certificate</dt>
                <dd className="mono">{ledger && ledger.lastRound > 0n ? `#${ledger.lastRound} · ${ago(lastIssued).replace(" min ago", "m").replace(" h ago", "h").replace(" d ago", "d").replace("s ago", "s")}` : "–"}</dd>
              </div>
            </dl>
            <p className="monitor__foot">
              Each diagnosis is signed with ML-DSA-87 and verified on chain by QoreChain’s <span className="mono">pqcVerify</span> precompile.
            </p>
          </aside>
        </section>

        {error && !pools && (
          <div className="banner" role="alert">Could not read the chain: {error}. Retrying every 20 seconds.</div>
        )}

        <Ward dx={dx} counts={counts} ledger={ledger} onOpen={setOpen} loading={!pools} />
        <Certificates ledger={ledger} rounds={rounds} />
        <Method />
      </main>

      <footer className="foot">
        <div className="foot__grid">
          <div>
            <p className="brand__name">Pool Doctor</p>
            <p className="muted">
              Built for <a href="https://build.qorechain.io">Build Before Q-Day</a>, the QoreChain Developer Fest. Testnet
              only: test tokens have no value.
            </p>
          </div>
          <div>
            <p className="label">Built with</p>
            <p className="muted">
              create-qorechain-dapp · @qorechain/sdk · QoreX · ML-DSA-87 (pqcSign, pqcVerify) · pqcKeyStatus and pqcVerify precompiles · Foundry · viem
            </p>
          </div>
          <div>
            <p className="label">Source</p>
            <p className="muted">
              <a href="https://github.com/Oluwatimothy/pool-doctor">github.com/Oluwatimothy/pool-doctor</a> · MIT
            </p>
          </div>
        </div>
      </footer>

      {openDx && fit && pools && (
        <PatientChart
          d={openDx}
          pools={pools}
          fit={fit}
          ledger={ledger}
          wallet={wallet}
          onConnect={connect}
          onClose={() => setOpen(null)}
          onTreated={async () => {
            await load();
            if (wallet) await refreshWallet(wallet.address, wallet.name);
          }}
        />
      )}
    </>
  );
}
