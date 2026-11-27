import { useEffect, useState } from "react";
import { LEDGER_ADDRESS } from "../lib/ledger-abi";
import { explorerAddress, explorerTx, nativeHash, verifyRoundInBrowser, type LedgerState, type RoundEvent, type VerifiedRound } from "../lib/chain";
import { shortAddr, shortHash } from "../lib/format";

export function Certificates({ ledger, rounds }: { ledger: LedgerState | null; rounds: RoundEvent[] | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ hash: string; r?: VerifiedRound; err?: string } | null>(null);

  async function verify(hash: `0x${string}`) {
    if (!ledger) return;
    setBusy(hash);
    try {
      setResult({ hash, r: await verifyRoundInBrowser(hash, ledger.doctor) });
    } catch (e) {
      setResult({ hash, err: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="section section--ink" id="certificates" aria-labelledby="cert-h">
      <div className="section__head">
        <p className="eyebrow">02 · Certificates</p>
        <h2 className="h2" id="cert-h">Signed for a world with quantum computers.</h2>
        <p className="lede lede--sm">
          Every round, the Doctor signs all of its diagnoses with one ML-DSA-87 signature. The ledger contract rebuilds the text,
          reads the Doctor’s key from QoreChain’s key registry and checks it with the <span className="mono">pqcVerify</span> precompile
          before it records anything. Any contract can then ask <span className="mono">isHealthy(pool, maxAge)</span> before it trades.
        </p>
      </div>

      <div className="certgrid">
        <ol className="steps">
          <li><b>Read</b><span>The Doctor reads all pools and the block height.</span></li>
          <li><b>Sign</b><span>One ML-DSA-87 signature (4,627 bytes) over the whole round, in QoreSign message-signing-v1.</span></li>
          <li><b>Relay</b><span>Through an EVM window scoped to this one contract, for one transaction.</span></li>
          <li><b>Verify</b><span><span className="mono">pqcKeyStatus</span> (key registered, possession proven) then <span className="mono">pqcVerify</span>. A leaked secp256k1 key forges nothing.</span></li>
        </ol>

        <div className="rounds">
          <div className="rounds__head">
            <span className="label">Ledger</span>
            <a className="mono" href={explorerAddress(LEDGER_ADDRESS)} target="_blank" rel="noreferrer">{shortAddr(LEDGER_ADDRESS)}</a>
          </div>
          {!rounds ? (
            <p className="muted">Reading certified rounds…</p>
          ) : rounds.length === 0 ? (
            <p className="muted">No round certified yet.</p>
          ) : (
            <table className="tbl">
              <thead>
                <tr><th>Round</th><th>Height</th><th>Pools</th><th>Transaction</th><th /></tr>
              </thead>
              <tbody>
                {rounds.map((r) => (
                  <tr key={r.txHash}>
                    <td className="mono">#{r.round.toString()}</td>
                    <td className="mono">{r.height.toLocaleString("en-US")}</td>
                    <td className="mono">{r.pools.toString()}</td>
                    <td className="mono"><EvmTxLink hash={r.txHash} /></td>
                    <td>
                      <button className="btn btn--paper btn--sm" onClick={() => verify(r.txHash)} disabled={!!busy}>
                        {busy === r.txHash ? "Verifying…" : "Verify here"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {result && (
            <div className={`verify ${result.r?.valid ? "verify--ok" : "verify--bad"}`} aria-live="polite">
              {result.err ? (
                <p>Could not verify: {result.err}</p>
              ) : result.r ? (
                <>
                  <p className="verify__title">
                    {result.r.valid ? "Valid ML-DSA-87 signature" : "Signature does NOT verify"}{" "}
                    <span className="mono muted">· checked in your browser in {result.r.ms.toFixed(1)} ms</span>
                  </p>
                  <pre className="verify__text">{result.r.text}</pre>
                  <dl className="verify__meta">
                    <div><dt>Doctor key</dt><dd className="mono">{result.r.publicKeyBytes} bytes · sha256 {result.r.keyFingerprint}</dd></div>
                    <div><dt>Possession proven</dt><dd>{result.r.possessionProven ? "yes, on chain" : "no"}</dd></div>
                    <div><dt>Signature</dt><dd className="mono">{result.r.signatureBytes} bytes, taken from the transaction’s calldata</dd></div>
                  </dl>
                </>
              ) : null}
            </div>
          )}
          {ledger && (
            <p className="fine">
              Doctor <a className="mono" href={explorerAddress(ledger.doctor)} target="_blank" rel="noreferrer">{shortAddr(ledger.doctor)}</a> · the
              key is fetched from the chain, never from this page.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** Link an EVM transaction by its native hash, which is what the explorer indexes. */
function EvmTxLink({ hash }: { hash: string }) {
  const [h, setH] = useState("");
  useEffect(() => {
    let live = true;
    void nativeHash(hash).then((x) => live && setH(x));
    return () => {
      live = false;
    };
  }, [hash]);
  return h ? (
    <a href={explorerTx(h)} target="_blank" rel="noreferrer" title={h}>{shortHash(hash)}</a>
  ) : (
    <span>{shortHash(hash)}</span>
  );
}
