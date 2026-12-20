import { describe, expect, it } from "vitest";
import { buildReport, reportActions } from "../../src/report.js";
import { makeWorkspace, skill } from "../helpers.js";

const use = (name: string) =>
  JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { content: [{ type: "tool_use", name, input: {} }] } });

function sessions(n: number, lines: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) out[`~/.claude/projects/-p/s${i}.jsonl`] = (i === 0 ? lines.join("\n") : "{}") + "\n";
  return out;
}

describe("advisor", () => {
  it("proposes disabling MCP servers and skills with zero invocations across enough sessions", async () => {
    const ws = makeWorkspace({
      "~/.claude.json": JSON.stringify({ mcpServers: { github: { command: "github-mcp" }, notion: { command: "notion-mcp" } } }),
      "~/.claude/skills/pdf/SKILL.md": skill("pdf", "PDF helper"),
      "~/.claude/skills/k8s/SKILL.md": skill("k8s", "Kubernetes debugging"),
      ...sessions(3, [use("mcp__github__x")]),
    });
    const { report } = await buildReport({ cwd: ws.cwd, home: ws.home });
    const actions = reportActions(report);
    expect(actions.map((a) => a.id).sort()).toEqual(["claude-code/mcp/notion", "claude-code/skill/k8s", "claude-code/skill/pdf"]);
    const notion = actions.find((a) => a.id === "claude-code/mcp/notion");
    expect(notion?.tokens.accuracy).toBe("estimated");
    expect(notion?.reason).toBe("0 invocations in 3 sessions over 30d");
    expect(report.projected.savings.total).toBeGreaterThan(0);
  });

  it("does not call anything unused below --min-sessions, but explains why", async () => {
    const ws = makeWorkspace({
      "~/.claude.json": JSON.stringify({ mcpServers: { notion: { command: "notion-mcp" } } }),
      ...sessions(2),
    });
    const { report } = await buildReport({ cwd: ws.cwd, home: ws.home });
    expect(reportActions(report)).toEqual([]);
    expect(report.recommendations[0]?.detail).toMatch(/Only 2 session\(s\)/);
  });

  it("never marks items unused when no session logs exist; --include forces a trim", async () => {
    const ws = makeWorkspace({ ".cursor/mcp.json": JSON.stringify({ mcpServers: { github: { command: "github-mcp-server" } } }) });
    const { report } = await buildReport({ cwd: ws.cwd, home: ws.home });
    expect(reportActions(report)).toEqual([]);
    const cursor = report.agents.find((a) => a.agent === "cursor");
    expect(cursor?.items[0]?.usage).toEqual({ status: "unknown", invocations: null });
    expect(report.recommendations[0]?.title).toMatch(/Cannot verify usage/);

    const forced = await buildReport({ cwd: ws.cwd, home: ws.home, include: ["github"] });
    expect(reportActions(forced.report).map((a) => a.reason)).toEqual(["included via --include"]);
  });

  it("flags the same server configured under two names, large files and truncated AGENTS.md", async () => {
    const ws = makeWorkspace({
      "~/.claude.json": JSON.stringify({ mcpServers: { gh: { command: "npx github-mcp" }, github: { command: "npx github-mcp" } } }),
      "CLAUDE.md": "Detailed guidance paragraph number one with many words.\n\n".repeat(600),
      "AGENTS.md": "x ".repeat(20_000),
      ".cursor/rules/big.mdc": `---\nalwaysApply: true\n---\n${"Rule text sentence. ".repeat(400)}`,
    });
    const { report } = await buildReport({ cwd: ws.cwd, home: ws.home });
    const titles = report.recommendations.map((r) => r.title).join("\n");
    expect(titles).toMatch(/Same MCP server configured twice in Claude Code/);
    expect(titles).toMatch(/\.\/CLAUDE\.md loads [\d,]+ tokens/);
    expect(titles).toMatch(/\.\/AGENTS\.md is cut off by Codex CLI/);
    expect(titles).toMatch(/Cursor rule big\.mdc is always applied/);
  });

  it("totals keep exact and estimated tokens separate", async () => {
    const ws = makeWorkspace({
      "~/.claude.json": JSON.stringify({ mcpServers: { x: { command: "x" } } }),
      "CLAUDE.md": "Hello world, this is a project instruction file.\n",
    });
    const { report } = await buildReport({ cwd: ws.cwd, home: ws.home });
    const claude = report.agents.find((a) => a.agent === "claude-code");
    expect(claude?.totals.estimated).toBe(5560);
    expect(claude?.totals.exact).toBeGreaterThan(0);
    expect(claude?.totals.total).toBe((claude?.totals.exact ?? 0) + 5560);
    expect(claude?.byCategory.mcp.exact).toBe(0);
    expect(claude?.percentOfWindow).toBeCloseTo((claude!.totals.total / 200_000) * 100);
  });
});
