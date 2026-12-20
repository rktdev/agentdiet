import { utimesSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collectUsage, describeLogs, normalizeServerName, parseClaudeLine, parseCodexLine, usageFor } from "../../src/analyzers/usage.js";
import { scanAgents } from "../../src/scanners/index.js";
import { makeWorkspace, skill } from "../helpers.js";

const claudeToolUse = (name: string, input: unknown, ts = "2026-12-01T10:00:00Z") =>
  JSON.stringify({ type: "assistant", timestamp: ts, message: { content: [{ type: "tool_use", name, input }] } });

describe("Claude Code log parsing", () => {
  it("counts mcp__ tools, the Skill tool, slash commands and SKILL.md reads", () => {
    const mcp = {};
    const skills = {};
    parseClaudeLine(claudeToolUse("mcp__github__create_issue", {}), mcp, skills);
    parseClaudeLine(claudeToolUse("mcp__github__list_prs", {}, "2026-12-02T10:00:00Z"), mcp, skills);
    parseClaudeLine(claudeToolUse("Skill", { skill: "my-plugin:pdf" }), mcp, skills);
    parseClaudeLine(claudeToolUse("Read", { file_path: "/x/.claude/skills/release/SKILL.md" }), mcp, skills);
    parseClaudeLine(JSON.stringify({ type: "user", message: { content: "<command-name>/deploy</command-name>" } }), mcp, skills);
    parseClaudeLine("not json tool_use", mcp, skills);
    expect(mcp).toEqual({ github: { count: 2, lastUsed: "2026-12-02T10:00:00Z" } });
    expect(Object.keys(skills).sort()).toEqual(["deploy", "pdf", "release"]);
  });

  it("normalizes server names the way tool names encode them", () => {
    expect(normalizeServerName("my.server name")).toBe("my_server_name");
  });
});

describe("Codex log parsing", () => {
  it("counts MCP calls once per call_id and finds SKILL.md reads in shell calls", () => {
    const mcp = {};
    const skills = {};
    const seen = new Set<string>();
    const fc = (name: string, args: unknown, call_id: string) =>
      JSON.stringify({ timestamp: "2026-12-01T00:00:00Z", type: "response_item", payload: { type: "function_call", name, arguments: JSON.stringify(args), call_id } });
    parseCodexLine(fc("context7__resolve-library-id", { q: "react" }, "c1"), mcp, skills, seen);
    parseCodexLine(
      JSON.stringify({ type: "event_msg", payload: { type: "mcp_tool_call_begin", call_id: "c1", invocation: { server: "context7", tool: "x" } } }),
      mcp,
      skills,
      seen,
    );
    parseCodexLine(fc("mcp__linear__list_issues", {}, "c2"), mcp, skills, seen);
    parseCodexLine(fc("shell", { command: ["bash", "-lc", "cat ~/.codex/skills/sql/SKILL.md"] }, "c3"), mcp, skills, seen);
    expect(mcp).toMatchObject({ context7: { count: 1 }, linear: { count: 1 } });
    expect(skills).toMatchObject({ sql: { count: 1 } });
  });
});

describe("collectUsage", () => {
  it("reports found / none-found / unsupported and never claims zero usage without logs", async () => {
    const ws = makeWorkspace({
      "~/.claude.json": JSON.stringify({ mcpServers: { github: { command: "gh-mcp" }, notion: { command: "notion-mcp" } } }),
      "~/.claude/projects/-p/s1.jsonl": claudeToolUse("mcp__github__x", {}) + "\n",
      "~/.claude/projects/-p/s2.jsonl": "{}\n",
      "~/.claude/projects/-p/subagents/a.jsonl": "{}\n",
      "~/.claude/projects/-p/old.jsonl": claudeToolUse("mcp__notion__x", {}) + "\n",
      "~/.codex/sessions/.keep": "",
      ".cursor/mcp.json": JSON.stringify({ mcpServers: { figma: { url: "https://x" } } }),
    });
    const old = new Date(Date.now() - 90 * 86_400_000);
    utimesSync(ws.p("~/.claude/projects/-p/old.jsonl"), old, old);

    const scans = scanAgents(ws);
    const usage = await collectUsage(scans, { days: 30 });
    expect(usage["claude-code"].logs).toMatchObject({ status: "found", files: 3, sessions: 2 });
    expect(usage.codex.logs.status).toBe("none-found");
    expect(usage.cursor.logs.status).toBe("unsupported");

    const claudeItems = scans[0]?.items ?? [];
    const github = claudeItems.find((i) => i.name === "github");
    const notion = claudeItems.find((i) => i.name === "notion");
    expect(usageFor(github!, usage["claude-code"])).toMatchObject({ status: "used", invocations: 1 });
    expect(usageFor(notion!, usage["claude-code"])).toMatchObject({ status: "unused", invocations: 0 });

    const figma = scans[2]?.items.find((i) => i.name === "figma");
    expect(usageFor(figma!, usage.cursor)).toEqual({ status: "unknown", invocations: null });
    expect(describeLogs(usage.cursor.logs)).toMatch(/^no session logs found/);
    expect(describeLogs(usage.codex.logs)).toBe("no session logs found");
    expect(describeLogs(usage["claude-code"].logs)).toBe("2 sessions in last 30d");
  });

  it("matches skills by frontmatter name or directory name", async () => {
    const ws = makeWorkspace({
      "~/.claude/skills/pdf-tools/SKILL.md": skill("pdf", "PDF helper"),
      "~/.claude/projects/-p/s.jsonl": claudeToolUse("Read", { file_path: "~/.claude/skills/pdf-tools/SKILL.md" }) + "\n",
    });
    const scans = scanAgents(ws, ["claude-code"]);
    const usage = await collectUsage(scans, { days: 30 });
    expect(usageFor(scans[0]!.items[0]!, usage["claude-code"]).status).toBe("used");
  });
});
