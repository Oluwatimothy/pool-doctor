import { useMemo } from "react";
import { Status } from "../lib/engine";

/**
 * A heart-monitor trace whose rhythm is the diagnosis: a calm sinus rhythm for
 * STABLE, a quicker one for WATCH and FEVER, chaotic fibrillation for CRITICAL,
 * a flat line for FLATLINE and a broken, dotted baseline for UNKNOWN.
 * Two copies of one period scroll by, so the animation is seamless and costs nothing.
 */
export function Ecg({ status, seed = 1, height = 56, className = "" }: { status: Status; seed?: number; height?: number; className?: string }) {
  const W = 480;
  const H = height;
  const d = useMemo(() => trace(status, W, H, seed), [status, H, seed]);
  const speed = status === Status.CRITICAL ? 2.2 : status === Status.FEVER ? 3.4 : status === Status.WATCH ? 4.6 : 6;
  return (
    <svg className={`ecg ecg--${status} ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <g className="ecg__scroll" style={{ animationDuration: `${speed}s` }}>
        <path d={d} />
        <path d={d} transform={`translate(${W} 0)`} />
      </g>
    </svg>
  );
}

function rng(seed: number) {
  let s = seed * 9301 + 49297;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

function trace(status: Status, W: number, H: number, seed: number): string {
  const mid = H * 0.58;
  const r = rng(seed + status * 17);
  const pts: [number, number][] = [];
  const push = (x: number, y: number) => pts.push([x, y]);

  if (status === Status.FLATLINE) {
    for (let x = 0; x <= W; x += 8) push(x, mid + (r() - 0.5) * 0.8);
  } else if (status === Status.CRITICAL) {
    // Ventricular fibrillation: irregular, large, no PQRST shape.
    for (let x = 0; x <= W; x += 4) {
      const env = 0.55 + 0.45 * Math.sin((x / W) * Math.PI * 4 + seed);
      push(x, mid + Math.sin(x * 0.19 + r() * 1.4) * H * 0.32 * env + (r() - 0.5) * H * 0.18);
    }
    pts[pts.length - 1][1] = pts[0][1];
  } else if (status === Status.UNKNOWN) {
    for (let x = 0; x <= W; x += 12) push(x, mid);
  } else {
    const beats = status === Status.STABLE ? 3 : status === Status.WATCH ? 4 : 6;
    const amp = status === Status.FEVER ? 0.5 : 0.42;
    const period = W / beats;
    for (let b = 0; b < beats; b++) {
      const x0 = b * period;
      const k = period / 120;
      const jitter = status === Status.FEVER ? (r() - 0.5) * 6 : 0;
      push(x0, mid);
      push(x0 + 18 * k, mid);
      push(x0 + 24 * k, mid - H * 0.06); // P
      push(x0 + 30 * k, mid);
      push(x0 + 40 * k, mid);
      push(x0 + 43 * k, mid + H * 0.08); // Q
      push(x0 + 48 * k + jitter, mid - H * amp); // R
      push(x0 + 53 * k, mid + H * 0.2); // S
      push(x0 + 58 * k, mid);
      push(x0 + 72 * k, mid);
      push(x0 + 82 * k, mid - H * 0.11); // T
      push(x0 + 92 * k, mid);
    }
    push(W, mid);
  }
  return pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
}
