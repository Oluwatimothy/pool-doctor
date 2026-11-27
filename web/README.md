# Pool Doctor: web app

Vite + React + TypeScript, scaffolded with `create-qorechain-dapp --template fullstack-web`. See the [root README](../README.md).

```bash
npm install
npm run dev    # http://localhost:5173 (REST is proxied through /lcd)
npm test       # engine tests
npm run build
```

In production, `vercel.json` rewrites `/lcd/*` to `https://api-testnet.qore.host/*` because the public REST API sends no CORS headers.
