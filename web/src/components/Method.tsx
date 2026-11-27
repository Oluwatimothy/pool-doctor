export function Method() {
  return (
    <section className="section" id="method" aria-labelledby="method-h">
      <div className="section__head">
        <p className="eyebrow">03 · Method</p>
        <h2 className="h2" id="method-h">How the Doctor reaches a diagnosis.</h2>
      </div>

      <div className="method">
        <article className="mcard">
          <span className="mcard__n mono">i</span>
          <h3>A consensus no single pool can bend</h3>
          <p>
            Each pool is one opinion about a price. The Doctor fits one price per token to all of them at once, minimising the{" "}
            <em>absolute</em> disagreement, weighted by each pool’s depth in QOR. An absolute-error fit is robust: a broken pool
            cannot pull the consensus toward itself, it just stands out. The best fit always sits on a spanning tree of the pool
            graph, and the graph is small, so the Doctor tries every tree and keeps the best. Exact, deterministic, no solver.
          </p>
          <svg className="mgraph" viewBox="0 0 280 150" role="img" aria-label="Three pools in a triangle; two agree and fix the prices, the third is flagged">
            <line x1="40" y1="120" x2="140" y2="25" className="e e--ok" />
            <line x1="140" y1="25" x2="240" y2="120" className="e e--ok" />
            <line x1="40" y1="120" x2="240" y2="120" className="e e--bad" />
            <circle cx="40" cy="120" r="16" /><text x="40" y="124">QOR</text>
            <circle cx="140" cy="25" r="16" /><text x="140" y="29">fUSD</text>
            <circle cx="240" cy="120" r="16" /><text x="240" y="124">fETH</text>
            <text x="140" y="142" className="t--bad">pool 1: ×1.3M off</text>
          </svg>
        </article>

        <article className="mcard">
          <span className="mcard__n mono">ii</span>
          <h3>A diagnosis that admits what it doesn’t know</h3>
          <table className="tbl tbl--plain">
            <tbody>
              <tr><td><span className="pill pill--ok"><i />Stable</span></td><td className="mono">&lt; 1%</td></tr>
              <tr><td><span className="pill pill--warn"><i />Watch</span></td><td className="mono">1 – 5%</td></tr>
              <tr><td><span className="pill pill--warn"><i />Fever</span></td><td className="mono">5 – 25%</td></tr>
              <tr><td><span className="pill pill--crit"><i />Critical</span></td><td className="mono">&gt; 25%</td></tr>
              <tr><td><span className="pill pill--flat"><i />Flatline</span></td><td>a side worth under 1 QOR</td></tr>
              <tr><td><span className="pill pill--unk"><i />No second opinion</span></td><td>the only pool for its pair</td></tr>
            </tbody>
          </table>
          <p>
            Second opinions only count from pools with real depth. A pool whose price nobody else can confirm is never called
            healthy by default.
          </p>
        </article>

        <article className="mcard">
          <span className="mcard__n mono">iii</span>
          <h3>A treatment that cannot lose</h3>
          <p>
            The cure for a mispriced pool is a trade: sell into it what it overprices. The Doctor routes that trade as a loop that
            starts and ends in QOR through healthy pools, sizes every leg under the chain’s 5% price-impact rule, checks each leg
            with the chain’s own quote engine, and sends all legs as <strong>one</strong> transaction. The last leg must return more
            QOR than went in, or the chain cancels everything. QoreX adds the ML-DSA-87 signature; the arbitrage profit is the
            healer’s fee. That is how markets correct themselves.
          </p>
        </article>
      </div>

      <div className="qsafe">
        <h3 className="h3">What is post-quantum here, precisely</h3>
        <ul>
          <li><b>Every treatment</b> is a native QoreChain transaction carrying a hybrid secp256k1 + ML-DSA-87 signature, added by QoreX.</li>
          <li><b>Every certificate</b> is signed with ML-DSA-87 and verified on chain against the key in QoreChain’s registry, with possession proven.</li>
          <li><b>The relayer’s EVM window</b> is opened by a hybrid-signed message and admits one transaction to one contract. Its classical key alone can do nothing else.</li>
          <li><b>Nothing classical is trusted</b> for a certificate: forging one needs the Doctor’s ML-DSA-87 key, which a quantum computer cannot derive from its public key.</li>
        </ul>
      </div>
    </section>
  );
}
