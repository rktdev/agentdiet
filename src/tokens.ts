import { countTokens as o200kCount } from "gpt-tokenizer/encoding/o200k_base";
import type { TextStats, TokenCount, TokenTotals } from "./types.js";

export const TOKENIZER_NAME = "o200k_base";

const NO_SPECIAL = { disallowedSpecial: new Set<string>() };

/** Counts tokens with the bundled o200k_base BPE. Special-token strings are counted as plain text. */
export function countTokens(text: string): number {
  if (text.length === 0) return 0;
  return o200kCount(text, NO_SPECIAL);
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lines++;
  return text.endsWith("\n") ? lines : lines + 1;
}

export function textStats(text: string): TextStats {
  return { bytes: Buffer.byteLength(text, "utf8"), lines: countLines(text), tokens: countTokens(text) };
}

export function exact(tokens: number, basis: string): TokenCount {
  return { tokens, accuracy: "exact", basis };
}

export function estimated(tokens: number, basis: string): TokenCount {
  return { tokens, accuracy: "estimated", basis };
}

export function measure(text: string, basis = `${TOKENIZER_NAME} count of injected text`): TokenCount {
  return exact(countTokens(text), basis);
}

export function zeroTotals(): TokenTotals {
  return { exact: 0, estimated: 0, total: 0 };
}

export function addToTotals(totals: TokenTotals, count: TokenCount): TokenTotals {
  if (count.accuracy === "exact") totals.exact += count.tokens;
  else totals.estimated += count.tokens;
  totals.total = totals.exact + totals.estimated;
  return totals;
}

export function sumTotals(list: TokenTotals[]): TokenTotals {
  const out = zeroTotals();
  for (const t of list) {
    out.exact += t.exact;
    out.estimated += t.estimated;
  }
  out.total = out.exact + out.estimated;
  return out;
}

export function subtractTotals(a: TokenTotals, b: TokenTotals): TokenTotals {
  const exactPart = Math.max(0, a.exact - b.exact);
  const estimatedPart = Math.max(0, a.estimated - b.estimated);
  return { exact: exactPart, estimated: estimatedPart, total: exactPart + estimatedPart };
}
