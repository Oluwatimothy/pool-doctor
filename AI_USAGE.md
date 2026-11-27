# AI usage

Pool Doctor was built by a human builder working with an AI coding agent (Claude, by Anthropic, running in Claude Code with access to the terminal and the builder's browser).

## Workflow

1. **Research.** The agent read the fest rules, the QoreChain docs (QoreX dApp integration, QoreSign message-signing-v1, EVM precompiles, EVM windows, the AMM module, account abstraction) and every public project page to find an idea nobody had built. It queried the live testnet (AMM pools and params, active precompiles, permission schema) and found that the native AMM's pools were mispriced, which became the project.
2. **Verification before building.** It checked the QoreX extension's own code to confirm QoreX can decode and sign `MsgSwapExactIn` (QoreX refuses messages it cannot display), and confirmed byte-for-byte what QoreX signs for message signing.
3. **Build.** The agent wrote the Solidity ledger and its Foundry tests, the diagnosis engine (robust L1 consensus by spanning-tree enumeration, prescription planner) and its tests, the rounds script, and the React app and its design.
4. **On-chain testing.** It registered the doctor's ML-DSA-87 key, deployed the ledger, dry-ran `certify` against the live precompiles, recorded round 1, and ran a real treatment through QoreX in the builder's browser.

## Human contribution

The builder chose the fest and the category, set the quality bar and the design direction (no generic templates), owns the GitHub, X and QoreX accounts, funded the doctor account from their QoreX wallet, approved every publication, and reviewed the result.

## What was checked, not assumed

- The signed bytes: TypeScript and Solidity share a golden test string, and `rounds.ts` compares its bytes with the deployed contract's `signedBytes` before relaying.
- The treatment plan: re-checked against the chain's own quote endpoint before every signature.
- The live result: the treatment transaction and the certificate transaction are on chain and linked from the README.
