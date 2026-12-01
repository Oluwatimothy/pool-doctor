# AI usage

Pool Doctor was built by one human builder working with an AI coding agent: **Claude (Anthropic), running in Claude Code**, with access to a terminal, the QoreChain testnet, and the builder's own browser (where QoreX runs). This file documents the workflow, what the agent generated, what the human decided, and how every AI-generated claim was checked.

| | |
|---|---|
| Agent | Claude in Claude Code (terminal + browser automation) |
| Builder | @Oluwatimothy: direction, decisions, accounts, approvals, review |
| Build time | ~1 h 20 min for the first working version (27 Nov), then daily iterations to 1 Dec |
| Generated | Solidity ledger (600 lines), TypeScript engine, scripts and app (~3,800 lines), CSS (370 lines) |
| Tests | 92 web tests (vitest) + 29 Foundry tests, all generated, all run before every push |
| On chain | 3 certified rounds, a real treatment through QoreX, key registration with proof of possession |

## Division of labour

| Work | Agent | Builder |
|---|---|---|
| Choosing to enter, the category, the quality bar | | ✓ |
| Finding the idea (reading every fest project, querying the live AMM) | ✓ | approved |
| Contract, engine, scripts, UI, tests, README | ✓ | reviewed |
| Visual direction ("no generic template") | proposed | set and judged |
| QoreX approvals, funding the doctor account | drove the browser | authorised, own wallet |
| Publishing: repo, X video, project page | prepared | owns the accounts, approved each post |
| Spotting bugs in the live app | | ✓ (see below) |

## Workflow

1. **Research before code.** The agent read the fest rules, the QoreChain docs (QoreX integration, QoreSign message-signing-v1, EVM precompiles, EVM windows, the AMM module) and every public project page, to find an idea nobody had built. It queried the live testnet (AMM pools and parameters, active precompiles) and found that the native AMM's pools were badly mispriced: pool 1 priced fETH about 1.3 million times above the rest of the market. That measurement became the project.
2. **Verify the wallet before designing around it.** The agent read the QoreX extension's own code to confirm it can decode and sign `MsgSwapExactIn` (QoreX refuses messages it cannot display) and to see byte for byte what `signArbitrary` signs. The contract was then written to rebuild exactly those bytes.
3. **Build in small, tested pieces.** Engine first (robust consensus price by spanning-tree enumeration, diagnosis, treatment planner), each function with tests; then `PoolDoctorLedger.sol` with Foundry tests and mock precompiles; then the rounds script; then the interface.
4. **Test against the real chain, not only mocks.** The agent registered the doctor's ML-DSA-87 key (with proof of possession), deployed the ledger, dry-ran `certify` against the live `pqcKeyStatus` and `pqcVerify` precompiles in simulation, then recorded round 1 and ran a real treatment through QoreX in the builder's browser.
5. **Keep proving it after launch.** Daily commits added re-verification: an in-browser "Verify here" (pulls the signature out of calldata, fetches the key, runs ML-DSA-87 locally), a read-only `npm run verify` that CI runs weekly against testnet, round 3 (30 Nov, which found pool 5 newly critical), and a golden test that rebuilds round 3's signed text byte for byte from the pools at that block height.

## How AI-generated work was checked

- **Two implementations must agree.** TypeScript and Solidity both build the round text; a shared golden string and `rounds.ts` compare them before any signature is relayed.
- **The chain gets a second opinion.** Every treatment leg is re-quoted by the AMM module itself before QoreX is asked to sign.
- **Real cryptography in tests.** Re-verification tests sign with a freshly generated ML-DSA-87 key and check that one flipped byte or one changed word fails.
- **Golden data from the chain.** Round 3's real pool reserves are a fixture; the engine must reproduce the exact 202 signed bytes.
- **Nothing pushed without `npm test` + `npm run build` + `forge test`;** CI repeats all three plus the on-chain verification.

## Where the agent was wrong, and how it was caught

- **Explorer links to EVM transactions were broken.** The agent linked 0x hashes; the builder clicked one and got "not found". The agent then discovered the explorer indexes the *native* hash and added a resolver (`nativeHash`) that looks it up via REST, with tests.
- **A wrong test assertion.** The agent's first slippage test expected the wrong minimum for chained legs; the test failed, and the agent corrected its own expectation after re-deriving the rule (each leg's minimum is its expected output less exactly the allowance).
- **A byte count in a test.** The agent miscounted the signing prefix (34 vs 33 bytes); the test failed and was fixed against the number the rounds script actually printed (202).
- **Secrets stayed local.** An attempt to automate rounds in GitHub Actions would have needed the doctor's mnemonic as a repository secret; an automatic safety check stopped the upload, and the workflow was made manual instead. The mnemonic never leaves the builder's machine.

## Human decisions that changed the project

- Rejected generic-looking design and set a "no AI-slop" bar; the clinic/ward visual language came from that.
- Asked that the README live link be corrected and that only the builder appear as contributor.
- Chose the demo video flow and posted it from their own X account.

## Audit it yourself

```bash
cd contracts && npm install && npm run verify   # re-checks every certified round on testnet, no keys
cd web && npm install && npm test                # 92 tests
cd contracts && forge test                       # 29 tests
```
