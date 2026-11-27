# Pool Doctor: contracts

Foundry project scaffolded with `create-qorechain-dapp --template foundry`. See the [root README](../README.md).

- `src/PoolDoctorLedger.sol`: ML-DSA-87 signed pool health certificates, verified with the `pqcKeyStatus` and `pqcVerify` precompiles.
- `test/PoolDoctorLedger.t.sol`: 25 tests including fuzzing.
- `scripts/window.ts`: register the ML-DSA-87 key and open an EVM window (from the template).
- `scripts/rounds.ts`: diagnose, sign and record a round.

```bash
forge test
npm run window status
npm run deploy:testnet
npm run rounds -- --dry
```
