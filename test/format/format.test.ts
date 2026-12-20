import { describe, expect, it } from "vitest";
import { materializeDemo } from "../../src/demo/fixture.js";
import { publicReport, redact } from "../../src/format/json.js";
import { fmtK, fmtSavedPct, fmtWindow } from "../../src/format/numbers.js";
import { bar, colorEnabled, createStyle, renderScan, visibleLength, wrap } from "../../src/format/terminal.js";
import { buildReport } from "../../src/report.js";
import { makeWorkspace } from "../helpers.js";

describe("numbers", () => {
  it("formats compact values", () => {
    expect([fmtK(842), fmtK(12_600), fmtK(999_949), fmtK(1_234_567)]).toEqual(["842", "12.6k", "999.9k", "1.23M"]);
    expect([fmtSavedPct(0.12), fmtSavedPct(62.4), fmtSavedPct(0)]).toEqual(["0.1%", "62%", "0%"]);
    expect([fmtWindow(200_000), fmtWindow(1_000_000), fmtWindow(128_500)]).toEqual(["200k", "1M", "128,500"]);
  });
});

describe("terminal styling", () => {
  it("respects NO_COLOR, FORCE_COLOR, --no-color and TTY detection", () => {
    expect(colorEnabled({ env: {}, isTTY: true })).toBe(true);
    expect(colorEnabled({ env: {}, isTTY: false })).toBe(false);
    expect(colorEnabled({ env: { NO_COLOR: "1" }, isTTY: true })).toBe(false);
    expect(colorEnabled({ env: { FORCE_COLOR: "1" }, isTTY: false })).toBe(true);
    expect(colorEnabled({ env: { FORCE_COLOR: "1" }, isTTY: true, noColor: true })).toBe(false);
    expect(createStyle(false).red("x")).toBe("x");
    expect(visibleLength(createStyle(true).red("abc"))).toBe(3);
  });

  it("draws bars and wraps text", () => {
    expect(bar(50, 10)).toBe("█████░░░░░");
    expect(bar(0.1, 10)).toBe("█░░░░░░░░░");
    expect(wrap("aaa bbb ccc", 7)).toEqual(["aaa bbb", "ccc"]);
  });

  it("renders the demo scan without ANSI codes when color is off", async () => {
    const demo = materializeDemo({ root: makeWorkspace().root + "/demo" });
    const { report } = await buildReport({ cwd: demo.cwd, home: demo.home, demo: true });
    const out = renderScan(report, { style: createStyle(false) });
    expect(out).not.toMatch(/\u001b\[/);
    expect(out).toContain("[DEMO]");
    expect(out).toContain("no session logs found");
    expect(out).toContain("unknown: no session logs found");
    expect(out).toMatch(/~ estimated: MCP tool schemas are never fetched/);
    expect(out).toMatch(/Claude Code\s+60,945/);
  });
});

describe("JSON output", () => {
  it("redacts credentials", () => {
    expect(redact("npx pg postgresql://admin:hunter2@db/acme")).toBe("npx pg postgresql://***@db/acme");
    expect(redact("server --api-key sk-abcdefghijklmnopqrstuvwxyz")).toBe("server --api-key ***");
    expect(redact("TOKEN=ghp_abcdefghijklmnopqrstuvwxyz123")).toBe("TOKEN=***");
  });

  it("never includes raw config entries or file contents", async () => {
    const ws = makeWorkspace({
      "~/.claude.json": JSON.stringify({ mcpServers: { gh: { command: "gh-mcp", env: { GITHUB_TOKEN: "ghp_supersecretvalue1234567890" } } } }),
      "CLAUDE.md": "Secret project plans.\n",
    });
    const { report } = await buildReport({ cwd: ws.cwd, home: ws.home });
    const json = JSON.stringify(publicReport(report));
    expect(json).not.toContain("ghp_supersecretvalue");
    expect(json).not.toContain("Secret project plans");
    expect(json).toContain('"accuracy":"estimated"');
    expect(json).toContain('"accuracy":"exact"');
  });
});
