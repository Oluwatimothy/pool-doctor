import { Status } from "./engine";

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
const plain = (d: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: d });

/** A price or amount in whole tokens, readable at any magnitude. */
export function num(x: number): string {
  if (!Number.isFinite(x)) return "—";
  const a = Math.abs(x);
  if (a === 0) return "0";
  if (a >= 1e6) return compact.format(x);
  if (a >= 100) return plain(0).format(x);
  if (a >= 1) return plain(2).format(x);
  if (a >= 1e-4) return plain(6).format(x);
  return x.toExponential(2);
}

/** Base units to whole tokens. */
export const whole = (v: bigint, decimals: number): number => Number(v) / 10 ** decimals;

/** A deviation in bps, as a human reads it. Above +100 % we switch to a multiplier. */
export function deviation(bps: number): string {
  if (!Number.isFinite(bps)) return "—";
  if (bps >= 10_000) {
    const mult = 1 + bps / 10_000;
    return `×${compact.format(mult)}`;
  }
  const pct = bps / 100;
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "±";
  const a = Math.abs(pct);
  return `${sign}${a < 0.01 ? "0.00" : a < 10 ? a.toFixed(2) : a.toFixed(1)}%`;
}

export const STATUS_LABEL: Record<Status, string> = {
  [Status.STABLE]: "Stable",
  [Status.WATCH]: "Watch",
  [Status.FEVER]: "Fever",
  [Status.CRITICAL]: "Critical",
  [Status.FLATLINE]: "Flatline",
  [Status.UNKNOWN]: "No second opinion",
};

export const STATUS_TONE: Record<Status, string> = {
  [Status.STABLE]: "ok",
  [Status.WATCH]: "warn",
  [Status.FEVER]: "warn",
  [Status.CRITICAL]: "crit",
  [Status.FLATLINE]: "flat",
  [Status.UNKNOWN]: "unk",
};

export const shortHash = (h: string, n = 6) => `${h.slice(0, n + (h.startsWith("0x") ? 2 : 0))}…${h.slice(-4)}`;
export const shortAddr = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;

export function ago(tsSeconds: number): string {
  const s = Math.max(0, Math.round(Date.now() / 1000 - tsSeconds));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}
