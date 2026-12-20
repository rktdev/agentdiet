export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** Compact token count: 842, 12.6k, 1.23M. */
export function fmtK(n: number): string {
  const v = Math.round(n);
  if (Math.abs(v) < 1000) return String(v);
  if (Math.abs(v) < 999_950) return `${(v / 1000).toFixed(1)}k`;
  return `${(v / 1_000_000).toFixed(2)}M`;
}

export function fmtPct(n: number, digits = 1): string {
  return `${n.toFixed(digits)}%`;
}

/** Savings percentage: whole numbers, but never rounds a real saving down to "0%". */
export function fmtSavedPct(n: number): string {
  if (n > 0 && n < 1) return `${n.toFixed(1)}%`;
  return `${Math.round(n)}%`;
}

/** Window sizes: 200k, 1M, 128k, 272k. */
export function fmtWindow(n: number): string {
  if (n >= 1_000_000 && n % 1_000_000 === 0) return `${n / 1_000_000}M`;
  if (n % 1000 === 0) return `${n / 1000}k`;
  return fmtInt(n);
}

export function pctOf(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}
