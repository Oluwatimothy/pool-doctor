import type { TokenMeta } from "./engine";

/** Tokens seen in QoreChain testnet (diana) AMM pools, read from their ERC-20 contracts on 27 Nov 2026. */
export const KNOWN_TOKENS: Record<string, TokenMeta & { name: string }> = {
  uqor: { denom: "uqor", symbol: "QOR", decimals: 6, name: "QoreChain" },
  "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA": {
    denom: "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA",
    symbol: "fUSD",
    decimals: 6,
    name: "Fest USD",
  },
  "erc20:0x02292293c13880a26242690eb70a0e42B8E91c28": {
    denom: "erc20:0x02292293c13880a26242690eb70a0e42B8E91c28",
    symbol: "fETH",
    decimals: 18,
    name: "Fest ETH",
  },
  "erc20:0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A": {
    denom: "erc20:0x4604e7E45b2ecdbfbDc157103f5B2b62cb16451A",
    symbol: "fBTC",
    decimals: 8,
    name: "Fest BTC",
  },
  "erc20:0xa5b3c3Fb92E2E89555F9909b9004C65F3542eE23": {
    denom: "erc20:0xa5b3c3Fb92E2E89555F9909b9004C65F3542eE23",
    symbol: "QWAKK",
    decimals: 6,
    name: "Qwakk",
  },
  "erc20:0x36a4D630898e22dedD8eF5978FC8C527D1698456": {
    denom: "erc20:0x36a4D630898e22dedD8eF5978FC8C527D1698456",
    symbol: "QCAT",
    decimals: 6,
    name: "Quantum Cat",
  },
};

const cache = new Map<string, TokenMeta & { name: string }>(Object.entries(KNOWN_TOKENS));

export function tokenMeta(denom: string): TokenMeta & { name: string } {
  const hit = cache.get(denom);
  if (hit) return hit;
  // Unknown denom: show a short form; decimals are resolved by resolveTokens() before diagnosis.
  const short = denom.startsWith("erc20:") ? `${denom.slice(6, 12)}…` : denom;
  return { denom, symbol: short, decimals: 6, name: denom };
}

/** Read symbol and decimals of any ERC-20 denom we have not seen, from the EVM JSON-RPC. */
export async function resolveTokens(denoms: string[], evmRpc: string): Promise<void> {
  const todo = denoms.filter((d) => !cache.has(d) && d.startsWith("erc20:"));
  await Promise.all(
    todo.map(async (d) => {
      const addr = d.slice(6);
      try {
        const [sym, dec] = await Promise.all([ethCall(evmRpc, addr, "0x95d89b41"), ethCall(evmRpc, addr, "0x313ce567")]);
        cache.set(d, { denom: d, symbol: decodeString(sym) || addr.slice(0, 8), decimals: Number(BigInt(dec)), name: d });
      } catch {
        /* keep the fallback */
      }
    }),
  );
}

async function ethCall(rpc: string, to: string, data: string): Promise<string> {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
  });
  const j = (await res.json()) as { result?: string };
  if (!j.result || j.result === "0x") throw new Error("empty");
  return j.result;
}

function decodeString(hex: string): string {
  const b = hex.slice(2);
  const len = parseInt(b.slice(64, 128), 16);
  const bytes = b.slice(128, 128 + len * 2);
  let s = "";
  for (let i = 0; i < bytes.length; i += 2) s += String.fromCharCode(parseInt(bytes.slice(i, i + 2), 16));
  return s;
}
