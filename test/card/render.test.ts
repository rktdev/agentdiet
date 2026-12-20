import { describe, expect, it } from "vitest";
import { buildCardModel, CARD_HEIGHT, CARD_WIDTH, fontsDir, PALETTE, renderCardPng, renderCardSvg } from "../../src/card/render.js";
import type { CardSummary } from "../../src/types.js";

const t = (exact: number, estimated: number) => ({ exact, estimated, total: exact + estimated });

const SUMMARY: CardSummary = {
  agent: "claude-code",
  before: { totals: t(9200, 32000), byCategory: { mcp: t(0, 32000), skills: t(1200, 0), instructions: t(8000, 0) } },
  after: { totals: t(5100, 7500), byCategory: { mcp: t(0, 7500), skills: t(400, 0), instructions: t(4700, 0) } },
  trimmed: { mcp: 6, skills: 5, instructions: 3 },
  contextWindow: 200_000,
};

function pngSize(png: Buffer): { width: number; height: number } {
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

describe("card model", () => {
  it("computes before/after, window percentages and category rows", () => {
    const m = buildCardModel(SUMMARY, { mode: "projected" });
    expect(m.headline).toEqual({ before: "41.2k", after: "12.6k" });
    expect(m.subline).toEqual({ prefix: "Claude Code startup context ", savings: "−69%", suffix: " · 20.6% → 6.3% of a 200k window" });
    expect(m.bars.map((b) => b.value)).toEqual(["41,200 tok · 20.6%", "12,600 tok · 6.3%"]);
    expect(m.bars[1]?.ratio).toBeCloseTo(12_600 / 41_200);
    expect(m.bars[1]?.label).toBe("AFTER (PROJECTED)");
    expect(m.rows.map((r) => [r.label, r.estimated, r.before, r.after, r.saved])).toEqual([
      ["MCP servers", true, "32.0k", "7.5k", "−24.5k"],
      ["Skills", false, "1.2k", "400", "−800"],
      ["Instructions", false, "8.0k", "4.7k", "−3.3k"],
    ]);
    expect(m.trimmed.total).toBe(14);
    expect(m.trimmed.label).toBe("items to trim");
    expect(buildCardModel(SUMMARY, { mode: "applied" }).trimmed.label).toBe("items trimmed");
  });

  it("handles nothing-to-trim and all-agent summaries", () => {
    const lean = buildCardModel({ ...SUMMARY, after: SUMMARY.before, trimmed: { mcp: 0, skills: 0, instructions: 0 } }, { mode: "projected" });
    expect(lean.subline.savings).toBe("±0%");
    expect(lean.trimmed.label).toBe("no dead weight found");
    expect(lean.rows.every((r) => r.saved === "—")).toBe(true);
    const all = buildCardModel({ ...SUMMARY, agent: "all" }, { mode: "projected" });
    expect(all.bars[0]?.value).toBe("41,200 tok");
    expect(all.headerRight).toBe("STARTUP CONTEXT AUDIT · ALL AGENTS");
  });
});

describe("card SVG", () => {
  const svg = renderCardSvg(buildCardModel(SUMMARY, { mode: "projected", demo: true }));

  it("is a 1200x630 SVG using only the telemetry palette", () => {
    expect(svg).toContain(`width="${CARD_WIDTH}" height="${CARD_HEIGHT}"`);
    const colors = new Set([...svg.matchAll(/#[0-9A-Fa-f]{6}/g)].map((m) => m[0].toUpperCase()));
    expect([...colors].every((c) => (Object.values(PALETTE) as string[]).includes(c))).toBe(true);
    expect(svg).toContain(`fill="${PALETTE.canvas}"`);
  });

  it("shows the required content and avoids banned styling", () => {
    for (const s of ["41.2k", "12.6k", "MCP servers", "Skills", "Instructions", "DEAD WEIGHT", "npx agentdiet", "[DEMO]", "MCP estimated"]) {
      expect(svg).toContain(s);
    }
    expect(svg).not.toMatch(/italic/i);
    expect(svg).not.toMatch(/gradient/i);
    expect(svg).not.toMatch(/>0[1-3]</);
    expect(svg).not.toMatch(/rx="(1[1-9]|[2-9]\d)"/);
  });

  it("escapes XML in dynamic text", () => {
    const m = buildCardModel(SUMMARY, { mode: "projected" });
    m.savedLine = "<&>";
    expect(renderCardSvg(m)).toContain("&lt;&amp;&gt;");
  });
});

describe("card PNG", () => {
  it("ships its own fonts and renders at 1x and 2x", async () => {
    expect(fontsDir()).toBeDefined();
    const svg = renderCardSvg(buildCardModel(SUMMARY, { mode: "applied" }));
    expect(pngSize(await renderCardPng(svg))).toEqual({ width: 1200, height: 630 });
    expect(pngSize(await renderCardPng(svg, 2))).toEqual({ width: 2400, height: 1260 });
  });
});
