# Pool Doctor

[![Built on QoreChain](https://build.qorechain.io/badge/pool-doctor.svg)](https://build.qorechain.io/p/pool-doctor)

**A clinic for QoreChain's markets.** Pool Doctor examines every pool in QoreChain's built-in exchange (the native AMM), works out what each token is really worth, and shows which pools are lying. It writes a post-quantum signed health certificate for every pool on chain, and lets anyone treat a sick pool in **one hybrid ML-DSA-87 signed transaction** that cannot lose QOR.

**Live app:** [pool-doctor-three.vercel.app](https://pool-doctor-three.vercel.app) · **Demo video (1:49):** [on X](https://x.com/Tim_0x1/status/2126434925985292300) · **Project page:** [build.qorechain.io/p/pool-doctor](https://build.qorechain.io/p/pool-doctor) · Category: **Quantum Pass** · Network: QoreChain testnet `qorechain-diana` · License: MIT

![Pool Doctor](docs/cover.png)

---

## Judge it in 3 minutes

1. Open the live app. The **ward** reads all native AMM pools live from `diana` and diagnoses them. At round 3 (30 Nov, height 10,999,486), two pools are **critical**: pool 1 (fETH/QOR) prices fETH about 770,000 times above what the rest of the market says (it was 1.3 million times at round 1, so someone has been trading it back), and pool 5 (fBTC/fUSD) has fallen to 99.35% *below* the market, a new case since round 2.
2. Click **Bed 01** to open its chart: findings, the consensus price, the treatment route, the guaranteed minimum. Every leg is re-checked against the chain's own quote engine before you can sign.
3. In **Certificates**, press **Verify here** on any round. Your browser pulls the ML-DSA-87 signature out of the transaction calldata, fetches the doctor's key from QoreChain's key registry, and verifies it locally (no server involved).
4. On chain: the treatment and the certificate transactions are linked in the table below.
5. Or skip the browser: `cd contracts && npm install && npm run verify` re-checks the whole ledger from testnet with no keys (see below). CI runs it on every push and weekly.

## Quantum Pass requirements, with proof

| Requirement | Where | Proof on `diana` |
|---|---|---|
| Built with `create-qorechain-dapp` | `web/` was scaffolded with the `fullstack-web` template and `contracts/` with the `foundry` template (`create-qorechain-dapp@0.14.0`) | `web/package.json`, `contracts/scripts/window.ts` |
| Connect QoreX | `web/src/lib/chain.ts`: `window.qorex.native.enable / getKey / signAndBroadcast` | the app's **Connect QoreX** button |
| Deploy on testnet | `PoolDoctorLedger` at [`0xFeD2f625B8a24f70BD9C96BfAaefAF98aAbacb70`](https://explore.qore.network/address/0xFeD2f625B8a24f70BD9C96BfAaefAF98aAbacb70) | deploy tx [`0xe1c27015…aff1f3`](https://explore.qore.network/tx/2780E8B6D62879347BD77123D2BE1E22B2F751595F2DE8AEB60E8F6D4DA74DC4) |
| A hybrid-signed transaction | A treatment from QoreX: 3 × `MsgSwapExactIn` in one transaction, carrying the ML-DSA-87 extension (QoreX `shield: shielded`) | [`0C74A3C1…3E05974`](https://explore.qore.network/tx/0C74A3C18A16060633EB6604C20A0C91280E209FA5441ADAFBE45844B3E05974) |

More hybrid-signed transactions by the doctor account: ML-DSA-87 key registration with proof of possession `BCEAC381…F68126`, scoped EVM window `46AD15F8…C6ED43`. Certified rounds (signature verified on chain by `pqcVerify`): round 1 [`0xc174afe6…33f75f`](https://explore.qore.network/tx/32B9064509677F62A99A9F31AAEAEB8C465E807D6BFFDBD6F9FF272ADE9B1CDA), round 2 [`0x75292b5a…800129`](https://explore.qore.network/tx/8FDE498D82FF1B021C8230BF200F1C2936F2463DB115C753FC7EAB8248E1453A), round 3 [`0xed99b825…7612de`](https://explore.qore.network/tx/02A4E24AC593BDFEE37CE931F9A314FE48953758E94922664EC098ABAD79FE26) (window `4785E155…034EB2`). (The explorer indexes EVM transactions by their native hash; the links use it.)

## What it does

**1. Diagnose.** Each pool is one opinion about a price. Pool Doctor fits one price per token to all pools at once by *weighted least absolute deviations*, anchored at QOR and weighted by each pool's depth in QOR. An absolute-error fit is robust: one broken pool cannot drag the consensus, it just stands out with a large residual. The optimum of an L1 fit on a graph lies on a spanning tree, and the pool graph is small, so the engine tries every spanning tree and keeps the best one. Exact, deterministic, no solver. ([`web/src/lib/engine.ts`](web/src/lib/engine.ts))

| Status | Rule |
|---|---|
| Stable | deviation < 1% |
| Watch | 1 – 5% |
| Fever | 5 – 25% |
| Critical | > 25% |
| Flatline | one side is worth under 1 QOR: the price is noise |
| No second opinion | the pool is a bridge in the graph of pools with real depth: there is nothing to compare it to, so the Doctor does not guess |

**2. Certify.** Every round, the doctor signs **one** ML-DSA-87 message (QoreSign message-signing-v1) listing every pool's status. `PoolDoctorLedger`:

- rebuilds the exact signed text on chain from the round's fields (`roundText`, `signedBytes`),
- reads the doctor's key from QoreChain's key registry with the `pqcKeyStatus` precompile (`0x…0a02`) and requires `registered`, algorithm ML-DSA-87 and `possessionProven`,
- verifies the signature with the `pqcVerify` precompile (`0x…0a01`),
- refuses replays (rounds strictly increase) and anything signed for another chain id.

No owner, no admin, no upgrade, no pause. Anyone may relay a round; only the doctor's ML-DSA-87 key can sign one. Other contracts can call `isHealthy(poolId, maxAge)` before they trade against a pool. Rounds are run with `npm run rounds` (two are on chain so far); [`.github/workflows/rounds.yml`](.github/workflows/rounds.yml) runs the same script from GitHub once the doctor's key is added as the `QORE_MNEMONIC` repository secret. The relaying EVM window is opened by a hybrid-signed message and admits **one** transaction to **one** contract.

**3. Treat.** The cure for a mispriced pool is a trade: sell into it what it overprices. The Doctor routes that trade as a loop that starts and ends in QOR through healthy pools, sizes every leg under the chain's 5% price-impact rule (`max_swap_impact_bps = 500`; we stay under 4.5%), checks each leg with the chain's quote endpoint, and sends all legs as **one** native transaction. The last leg's `min_out` is at least the QOR that went in, so if the trade would not pay for itself the chain cancels everything. QoreX shows every swap decoded and adds the ML-DSA-87 signature. The arbitrage profit is the healer's fee: that is how markets correct themselves.

```mermaid
flowchart LR
  subgraph Browser
    UI[Pool Doctor app] -->|REST via /lcd proxy| AMM[(native AMM pools)]
    UI -->|signAndBroadcast: 3 x MsgSwapExactIn| QX[QoreX: adds ML-DSA-87]
    UI -->|eth_call + local ML-DSA-87 verify| L
  end
  QX -->|hybrid-signed tx| AMM
  subgraph Doctor["Doctor (rounds.ts)"]
    R[rounds.ts: same engine] -->|pqcSign one round| S[signature]
    R -->|hybrid MsgOpenEVMWindow: 1 tx, ledger only| W[EVM window]
  end
  S --> L[PoolDoctorLedger]
  L -->|pqcKeyStatus 0x0a02| K[(key registry)]
  L -->|pqcVerify 0x0a01| V{valid?}
```

## Post-quantum design, precisely

- **Every treatment** is a native QoreChain transaction with a hybrid secp256k1 + ML-DSA-87 signature, added by QoreX. The app never touches a key.
- **Every certificate** is ML-DSA-87 signed and verified on chain against the key in QoreChain's registry, with possession proven. Forging one requires the doctor's ML-DSA-87 secret key. A quantum computer that recovers the doctor's or the relayer's secp256k1 key can still not forge a certificate.
- **The relayer's EVM window** is opened by a hybrid-signed message, scoped with `allowedTargets = [ledger]`, `maxTxs = 1`, ~100 blocks. A leaked classical key cannot use it for anything else.
- **Signed bytes are checked twice before relaying:** `rounds.ts` compares its bytes with the contract's `signedBytes(...)` and dry-runs `certify` (which runs both precompiles) before it spends anything.
- **The browser can verify any round on its own** ("Verify here"): calldata → signature, chain → key, contract → bytes, then `pqcVerify` locally.

## Testnet addresses

| What | Address |
|---|---|
| PoolDoctorLedger (EVM) | `0xFeD2f625B8a24f70BD9C96BfAaefAF98aAbacb70` |
| Doctor account | `qor1p5j6d9jv52k58ma0x3amvvrsls54s8373mzswl` = `0x0d25A6964CA2AD43eFaf347Bb63070fc29581e3E` |
| Builder's QoreX account (treatments) | `qor1n4vnwzvdkaw898ntcpf9fpxclkenp9n4tfnh55` |

## Run it

```bash
# web app (Vite + React), proxies REST to the public testnet
cd web && npm install && npm run dev          # http://localhost:5173
npm test                                      # 92 tests (vitest): golden round 3, engine, routing, tokens, formatting, chain reads, ledger, ML-DSA-87 re-verification, QoreX

# contracts (Foundry)
cd contracts && npm install && forge test     # 29 tests incl. fuzzing

# a round (needs the doctor's mnemonic in contracts/.env as QORE_MNEMONIC)
npm run rounds -- --dry                       # sign + verify in simulation, no transaction
npm run rounds                                # sign + record

# re-verify everything on testnet: read-only, no keys, no .env
npm run verify
```

`npm run verify` checks, from the chain alone: the doctor's key in QoreChain's registry (registered, ML-DSA-87, proof of possession); for every `RoundCertified` event, that the transaction succeeded and called `certify`, that the ML-DSA-87 signature in its calldata verifies **locally** over the bytes the contract rebuilds, and that rounds only increase; and that every pool's stored checkup matches the last round that named it. It exits non-zero if anything fails. Output today:

```
  ok   doctor's ML-DSA-87 key is registered (2,592 bytes)
  ok   doctor's key has proof of possession
round 1 at height 10871049: 7 pools, tx 0xc174afe6…33f75f
  ok     ML-DSA-87 signature verifies locally against the registered key
round 2 at height 10873149: 7 pools, tx 0x75292b5a…800129
  ok     ML-DSA-87 signature verifies locally against the registered key
round 3 at height 10999486: 7 pools, tx 0xed99b825…7612de
  ok     ML-DSA-87 signature verifies locally against the registered key
  ok   ledger's lastRound (3) is the newest certified round
  ok   every pool's stored checkup matches its last signed round (7/7)
All checks passed.
```

QoreX must be on testnet: click the version number at the bottom of the QoreX extension 7 times to enable Developer mode, then **Switch to testnet (diana)**.

## Tests

- `contracts/test/PoolDoctorLedger.t.sol`, 29 tests: the exact signed text (golden string shared with the TypeScript tests), tampered status / deviation / signature, replay and older rounds, another chain id, key not registered / no possession proof / wrong algorithm / wrong key length, inactive precompiles returning empty data, input bounds, the events emitted per pool and per round, a later round updating checkups without duplicating pools, every status name, an uncertified pool reading empty, and two fuzz properties (every field is bound by the signature; rounds must increase).
- `web/src/lib/format.test.ts` and `web/src/lib/chain.test.ts`, 13 tests: how prices and deviations are shown at every magnitude (the ×1.34M multiplier, dust in exponent form), status labels, and explorer links (EVM 0x hashes resolved to the native hash the explorer indexes, cached, with a safe fallback).
- `web/src/lib/engine.more.test.ts` and `web/src/lib/tokens.test.ts`, 20 tests: exact status boundaries, treatment routes that never pass through the sick pool or a dust pool, second opinions on cycles, the impact cap on either side of a pool, dose and slippage behaviour (every leg's minimum is its expected output less exactly the allowance), all six statuses in the round text, and token symbols and decimals read from ERC-20 contracts with a safe fallback.
- `web/src/lib/chain.rest.test.ts`, 13 tests with a mocked REST API and a mocked QoreX: pools, height and balances (bigints, no float rounding), HTTP errors naming the path, the AMM's own quote with the ERC-20 denom encoded, the chain's second opinion failing on a leg one unit short or at exactly 500 bps, waiting for a transaction (retries, then gives up), and QoreX connection errors in plain words (missing, too old, on mainnet).
- `web/src/lib/golden.test.ts`, 4 tests on the real pools at height 10,999,486: the engine rebuilds, byte for byte, the round 3 text the doctor signed and the ledger verified (202 signed bytes); pool 1 about 770,000x overpriced and pool 5 at -99.35%; the agreeing pools healthy and single-pool tokens unknown; the same snapshot always gives the same diagnosis.
- `web/src/lib/ledger.test.ts`, 9 tests against a mocked JSON-RPC node: reading the doctor, the last round and every pool's certificate; certified rounds newest first in 9,000-block pages that never go below the deploy block; and the in-browser re-verification run with a **real ML-DSA-87 key**: signature taken from the calldata, key fetched from the registry, valid when untouched, invalid when one signature byte is flipped or the round text differs, and a missing proof of possession reported.
- `web/src/lib/treat.test.ts`, 14 tests: the treatment decoded back from QoreX's request (one transaction, every leg with its own minimum, gas per leg), why a simulated route cannot run (impact rule or zero output), legs chained on the guaranteed amount, and "how long ago" at every boundary.
- `web/src/lib/engine.test.ts`, 19 tests: the fit is not bent by a broken pool in any corner of a triangle, status thresholds, flatline and no-second-opinion cases, fee and impact math, prescriptions that never lose QOR and never break the impact rule, and byte equality with the Solidity round text.

## Honest limits

- Testnet only; test tokens have no value. Pool 1 is genuinely broken on `diana` (a dust amount of fETH against millions of QOR). Treating it pays the healer a large amount of test QOR: that is arbitrage working as intended, sized by a dose slider and capped by the chain's impact rule. A full cure takes a couple of hundred doses.
- Pairs with a single pool cannot be diagnosed (no second opinion) and are labelled as such rather than called healthy.
- The planner uses constant-product math with the 0.30% fee; the chain's quote endpoint is the final check before signing, and `min_out` on every leg is the guarantee.
- The ledger trusts one doctor key by design (it is immutable). A multi-doctor quorum is a natural next step.

## Credits

Scaffolded with `create-qorechain-dapp` (QoreChain). Uses `@qorechain/sdk` (hybrid signing, `pqcSign` / `pqcVerify`, AMM message types, EVM window messages), `@qorechain/evm`, QoreX, QoreChain's `pqcKeyStatus` and `pqcVerify` precompiles, Foundry and forge-std, viem, React and Vite. Fonts: Instrument Serif, Geist and Geist Mono (Google Fonts). AI assistance is documented in [AI_USAGE.md](AI_USAGE.md).
