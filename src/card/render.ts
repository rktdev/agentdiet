import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fmtInt, fmtK, fmtPct, fmtSavedPct, fmtWindow, pctOf } from "../format/numbers.js";
import type { CardSummary, Category } from "../types.js";
import { AGENT_NAMES } from "../types.js";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

export const PALETTE = {
  canvas: "#0B0F14",
  panel: "#131A22",
  rule: "#222C38",
  text: "#E6EDF3",
  muted: "#8B949E",
  before: "#F85149",
  after: "#3FB950",
  highlight: "#58A6FF",
} as const;

const SANS = "Inter, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "'JetBrains Mono', 'SFMono-Regular', Menlo, Consolas, monospace";

export interface CardOptions {
  demo?: boolean;
  /** `applied` when the numbers come from a re-scan after `trim --apply`. */
  mode: "projected" | "applied";
}

export interface CardModel {
  headline: { before: string; after: string };
  subline: { prefix: string; savings: string; suffix: string };
  headerRight: string;
  demo: boolean;
  bars: { label: string; value: string; ratio: number; color: string }[];
  rows: { label: string; estimated: boolean; before: string; after: string; saved: string; hasSavings: boolean }[];
  trimmed: { total: number; label: string; lines: { count: number; label: string }[] };
  savedLine: string;
}

const ROW_LABELS: Record<Category, string> = { mcp: "MCP servers", skills: "Skills", instructions: "Instructions" };
const TRIM_LABELS: Record<Category, string> = {
  mcp: "MCP servers",
  skills: "skills",
  instructions: "duplicate blocks",
};

export function buildCardModel(summary: CardSummary, opts: CardOptions): CardModel {
  const before = summary.before.totals.total;
  const after = summary.after.totals.total;
  const saved = Math.max(0, before - after);
  const savedPct = pctOf(saved, before);
  const single = summary.agent !== "all";
  const window = summary.contextWindow;
  const windowLabel = fmtWindow(window);
  const agentLabel = single ? AGENT_NAMES[summary.agent as keyof typeof AGENT_NAMES] : "All agents";
  const value = (n: number) => (single ? `${fmtInt(n)} tok · ${fmtPct(pctOf(n, window))}` : `${fmtInt(n)} tok`);
  const cats: Category[] = ["mcp", "skills", "instructions"];
  const trimmedTotal = cats.reduce((s, c) => s + summary.trimmed[c], 0);

  return {
    headline: { before: fmtK(before), after: fmtK(after) },
    subline: single
      ? {
          prefix: `${agentLabel} startup context `,
          savings: saved > 0 ? `−${fmtSavedPct(savedPct)}` : "±0%",
          suffix: ` · ${fmtPct(pctOf(before, window))} → ${fmtPct(pctOf(after, window))} of a ${windowLabel} window`,
        }
      : { prefix: "Startup context across all agents ", savings: saved > 0 ? `−${fmtSavedPct(savedPct)}` : "±0%", suffix: " · summed per session" },
    headerRight: `STARTUP CONTEXT AUDIT · ${agentLabel.toUpperCase()}`,
    demo: opts.demo ?? false,
    bars: [
      { label: "BEFORE", value: value(before), ratio: before > 0 ? 1 : 0, color: PALETTE.before },
      { label: `AFTER (${opts.mode.toUpperCase()})`, value: value(after), ratio: before > 0 ? after / before : 0, color: PALETTE.after },
    ],
    rows: cats.map((c) => {
      const b = summary.before.byCategory[c].total;
      const a = summary.after.byCategory[c].total;
      return {
        label: ROW_LABELS[c],
        estimated: summary.before.byCategory[c].estimated > 0,
        before: fmtK(b),
        after: fmtK(a),
        saved: b - a > 0 ? `−${fmtK(b - a)}` : "—",
        hasSavings: b - a > 0,
      };
    }),
    trimmed: {
      total: trimmedTotal,
      label: trimmedTotal === 0 ? "no dead weight found" : opts.mode === "applied" ? "items trimmed" : "items to trim",
      lines: cats.map((c) => ({ count: summary.trimmed[c], label: TRIM_LABELS[c] })),
    },
    savedLine: saved > 0 ? `−${fmtK(saved)} tokens every session` : "startup context is already lean",
  };
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function text(
  x: number,
  y: number,
  content: string,
  attrs: { size: number; family?: string; weight?: number; fill?: string; anchor?: "start" | "end"; spacing?: number; preserve?: boolean },
): string {
  const a = [
    `x="${x}"`,
    `y="${y}"`,
    `font-family="${attrs.family ?? SANS}"`,
    `font-size="${attrs.size}"`,
    `font-weight="${attrs.weight ?? 400}"`,
    `fill="${attrs.fill ?? PALETTE.text}"`,
  ];
  if (attrs.anchor === "end") a.push(`text-anchor="end"`);
  if (attrs.spacing) a.push(`letter-spacing="${attrs.spacing}"`);
  if (attrs.preserve) a.push(`xml:space="preserve"`);
  return `<text ${a.join(" ")}>${content}</text>`;
}

const tspan = (content: string, fill: string, extra = "") => `<tspan fill="${fill}"${extra}>${esc(content)}</tspan>`;

export function renderCardSvg(model: CardModel): string {
  const W = CARD_WIDTH;
  const H = CARD_HEIGHT;
  const M = 56;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  out.push(`<title>agentdiet: ${esc(model.headline.before)} to ${esc(model.headline.after)} startup tokens</title>`);
  out.push(`<rect width="${W}" height="${H}" fill="${PALETTE.canvas}"/>`);

  const grid: string[] = [];
  for (let x = 40; x < W; x += 40) grid.push(`M${x} 0V${H}`);
  for (let y = 30; y < H; y += 40) grid.push(`M0 ${y}H${W}`);
  out.push(`<path d="${grid.join("")}" stroke="${PALETTE.panel}" stroke-width="1" opacity="0.55"/>`);

  // Header
  out.push(`<rect x="${M}" y="58" width="14" height="14" fill="${PALETTE.after}"/>`);
  out.push(text(M + 24, 72, "agentdiet", { size: 22, family: MONO, weight: 700 }));
  const header = (model.demo ? tspan("[DEMO]  ", PALETTE.highlight) : "") + tspan(model.headerRight, PALETTE.muted);
  out.push(text(W - M, 71, header, { size: 13, family: MONO, anchor: "end", spacing: 1.2, fill: PALETTE.muted }));

  // Headline
  out.push(
    text(
      M,
      146,
      tspan(model.headline.before, PALETTE.before) + tspan(" → ", PALETTE.muted) + tspan(model.headline.after, PALETTE.after) + tspan(" tokens", PALETTE.text),
      { size: 56, weight: 700 },
    ),
  );
  out.push(
    text(M, 188, tspan(model.subline.prefix, PALETTE.muted) + tspan(model.subline.savings, PALETTE.after, ' font-weight="600"') + tspan(model.subline.suffix, PALETTE.muted), {
      size: 22,
    }),
  );

  // Left panel: bars + category table
  const LX = M;
  const LW = 720;
  const PT = 220;
  const PH = 340;
  const pad = 32;
  const ix = LX + pad;
  const iw = LW - pad * 2;
  const right = ix + iw;
  out.push(`<rect x="${LX}" y="${PT}" width="${LW}" height="${PH}" rx="10" fill="${PALETTE.panel}"/>`);
  model.bars.forEach((bar, i) => {
    const base = PT + 42 + i * 66;
    out.push(text(ix, base, esc(bar.label), { size: 13, family: MONO, fill: PALETTE.muted, spacing: 1.2 }));
    out.push(text(right, base, esc(bar.value), { size: 15, family: MONO, anchor: "end" }));
    out.push(`<rect x="${ix}" y="${base + 12}" width="${iw}" height="20" rx="3" fill="${PALETTE.canvas}"/>`);
    const w = bar.ratio > 0 ? Math.max(4, Math.round(iw * Math.min(1, bar.ratio))) : 0;
    if (w > 0) out.push(`<rect x="${ix}" y="${base + 12}" width="${w}" height="20" rx="3" fill="${bar.color}"/>`);
  });
  out.push(`<rect x="${ix}" y="${PT + 168}" width="${iw}" height="1" fill="${PALETTE.rule}"/>`);
  const cols = { before: right - 184, after: right - 92, saved: right };
  const th = PT + 200;
  out.push(text(ix, th, "CATEGORY", { size: 12, family: MONO, fill: PALETTE.muted, spacing: 1.2 }));
  out.push(text(cols.before, th, "BEFORE", { size: 12, family: MONO, fill: PALETTE.muted, anchor: "end", spacing: 1.2 }));
  out.push(text(cols.after, th, "AFTER", { size: 12, family: MONO, fill: PALETTE.muted, anchor: "end", spacing: 1.2 }));
  out.push(text(cols.saved, th, "SAVED", { size: 12, family: MONO, fill: PALETTE.muted, anchor: "end", spacing: 1.2 }));
  model.rows.forEach((row, i) => {
    const y = th + 36 + i * 34;
    const label = tspan(row.label, PALETTE.text) + (row.estimated ? tspan("  est.", PALETTE.muted, ' font-size="14"') : "");
    out.push(text(ix, y, label, { size: 18 }));
    out.push(text(cols.before, y, esc(row.before), { size: 16, family: MONO, anchor: "end" }));
    out.push(text(cols.after, y, esc(row.after), { size: 16, family: MONO, anchor: "end" }));
    out.push(text(cols.saved, y, esc(row.saved), { size: 16, family: MONO, anchor: "end", fill: row.hasSavings ? PALETTE.after : PALETTE.muted }));
  });

  // Right panel: dead weight
  const RX = LX + LW + 24;
  const RW = W - M - RX;
  const rx = RX + 28;
  out.push(`<rect x="${RX}" y="${PT}" width="${RW}" height="${PH}" rx="10" fill="${PALETTE.panel}"/>`);
  out.push(text(rx, PT + 42, "DEAD WEIGHT", { size: 13, family: MONO, fill: PALETTE.muted, spacing: 1.2 }));
  const hasTrim = model.trimmed.total > 0;
  out.push(text(rx, PT + 132, String(model.trimmed.total), { size: 88, weight: 700, fill: hasTrim ? PALETTE.after : PALETTE.muted }));
  out.push(text(rx, PT + 168, esc(model.trimmed.label), { size: 20, weight: 600 }));
  model.trimmed.lines.forEach((line, i) => {
    const y = PT + 212 + i * 30;
    out.push(
      text(rx, y, tspan(String(line.count).padStart(2, " "), line.count > 0 ? PALETTE.text : PALETTE.muted) + tspan(`  ${line.label}`, PALETTE.muted), {
        size: 15,
        family: MONO,
        preserve: true,
      }),
    );
  });
  out.push(`<rect x="${rx}" y="${PT + 290}" width="${RW - 56}" height="1" fill="${PALETTE.rule}"/>`);
  out.push(text(rx, PT + 318, esc(model.savedLine), { size: 15, family: MONO, fill: hasTrim ? PALETTE.after : PALETTE.muted }));

  // Footer
  out.push(text(M, 602, tspan("$ ", PALETTE.muted) + tspan("npx agentdiet", PALETTE.highlight), { size: 20, family: MONO, weight: 700 }));
  out.push(
    text(W - M, 600, esc("100% local · reversible · files measured (o200k) · MCP estimated"), {
      size: 13,
      family: MONO,
      anchor: "end",
      fill: PALETTE.muted,
    }),
  );
  out.push("</svg>");
  return out.join("\n") + "\n";
}

/** Locates the bundled fonts both from `src/card/` (tests) and from `dist/` (published CLI). */
export function fontsDir(): string | undefined {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    const candidate = path.join(dir, "assets", "fonts");
    if (existsSync(path.join(candidate, "Inter-Regular.ttf"))) return candidate;
    dir = path.dirname(dir);
  }
  return undefined;
}

export const FONT_FILES = ["Inter-Regular.ttf", "Inter-SemiBold.ttf", "Inter-Bold.ttf", "JetBrainsMono-Regular.ttf", "JetBrainsMono-Bold.ttf"];

export async function renderCardPng(svg: string, scale = 1): Promise<Buffer> {
  const { Resvg } = await import("@resvg/resvg-js");
  const dir = fontsDir();
  const resvg = new Resvg(svg, {
    fitTo: { mode: "zoom", value: scale },
    background: PALETTE.canvas,
    font: {
      fontFiles: dir ? FONT_FILES.map((f) => path.join(dir, f)) : [],
      loadSystemFonts: !dir,
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
      monospaceFamily: "JetBrains Mono",
    },
    shapeRendering: 2,
    textRendering: 1,
  });
  return resvg.render().asPng();
}
