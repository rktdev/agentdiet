import { mkdirSync, symlinkSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scanClaudeCode } from "../../src/scanners/claude-code.js";
import type { InstructionItem, McpServerItem, SkillItem } from "../../src/types.js";
import { makeWorkspace, skill } from "../helpers.js";

describe("Claude Code scanner", () => {
  it("returns an undetected, empty scan when nothing exists", () => {
    const ws = makeWorkspace();
    const scan = scanClaudeCode(ws);
    expect(scan.detected).toBe(false);
    expect(scan.items).toEqual([]);
    expect(scan.warnings).toEqual([]);
  });

  it("finds user, local and project MCP servers with the right disable strategy", () => {
    const ws = makeWorkspace();
    ws.write(
      "~/.claude.json",
      JSON.stringify({
        mcpServers: { github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] } },
        projects: { [ws.cwd]: { mcpServers: { sentry: { type: "http", url: "https://mcp.sentry.dev/mcp" } } } },
      }),
    );
    ws.write(".mcp.json", JSON.stringify({ mcpServers: { postgres: { command: "pg-mcp" }, linear: { command: "x" } } }));
    ws.write(".claude/settings.local.json", JSON.stringify({ disabledMcpjsonServers: ["linear"] }));

    const mcp = scanClaudeCode(ws).items.filter((i): i is McpServerItem => i.kind === "mcp");
    const byName = Object.fromEntries(mcp.map((m) => [m.name, m]));
    expect(Object.keys(byName).sort()).toEqual(["github", "linear", "postgres", "sentry"]);

    expect(byName.github?.scope).toBe("user");
    expect(byName.github?.startup.accuracy).toBe("estimated");
    expect(byName.github?.disableOp).toEqual({ type: "json-remove", file: ws.p("~/.claude.json"), path: ["mcpServers", "github"] });

    expect(byName.sentry?.scope).toBe("local");
    expect(byName.sentry?.transport).toBe("http");
    expect(byName.sentry?.disableOp).toMatchObject({ path: ["projects", ws.cwd, "mcpServers", "sentry"] });

    expect(byName.postgres?.disableOp).toEqual({
      type: "json-array-add",
      file: ws.p(".claude/settings.local.json"),
      path: ["disabledMcpjsonServers"],
      value: "postgres",
    });
    expect(byName.linear?.enabled).toBe(false);
    expect(byName.linear?.enableOp).toMatchObject({ type: "json-array-remove", value: "linear" });
  });

  it("measures CLAUDE.md files exactly and follows @imports", () => {
    const ws = makeWorkspace({
      "~/.claude/CLAUDE.md": "# Global\n\nPrefer small commits.\n",
      "CLAUDE.md": "# Project\n\nSee @docs/style.md for style. Email me at a@b.co.\n",
      "docs/style.md": "Use two-space indentation.\n",
    });
    const instr = scanClaudeCode(ws).items.filter((i): i is InstructionItem => i.kind === "instruction");
    expect(instr.map((i) => i.name)).toEqual(["CLAUDE.md", "CLAUDE.md", "style.md"]);
    for (const i of instr) {
      expect(i.startup.accuracy).toBe("exact");
      expect(i.startup.tokens).toBeGreaterThan(0);
    }
    const imported = instr.find((i) => i.name === "style.md");
    expect(imported?.importedBy).toBe(ws.p("CLAUDE.md"));
    expect(instr[0]?.stats).toEqual({ bytes: 32, lines: 3, tokens: instr[0]?.stats.tokens });
  });

  it("counts only skill metadata at startup and keeps the body as on-demand", () => {
    const body = "Long instructions. ".repeat(200);
    const ws = makeWorkspace({
      "~/.claude/skills/pdf/SKILL.md": skill("pdf", "Extract text and tables from PDF files", body),
      ".claude/skills/release/SKILL.md": skill("release", "Draft release notes from git history"),
      ".claude/skills/not-a-skill/README.md": "nope",
    });
    const skills = scanClaudeCode(ws).items.filter((i): i is SkillItem => i.kind === "skill");
    expect(skills.map((s) => `${s.scope}:${s.name}`)).toEqual(["user:pdf", "project:release"]);
    const pdf = skills[0] as SkillItem;
    expect(pdf.startup.tokens).toBeLessThan(20);
    expect(pdf.onDemand.tokens).toBeGreaterThan(500);
    expect(pdf.disableOp).toEqual({ type: "remove-dir", dir: ws.p("~/.claude/skills/pdf") });
  });

  it("never offers to move a symlinked skill directory", () => {
    const ws = makeWorkspace({ "~/shared-skills/lint/SKILL.md": skill("lint", "Fix lint errors") });
    mkdirSync(ws.p("~/.claude/skills"), { recursive: true });
    symlinkSync(ws.p("~/shared-skills/lint"), ws.p("~/.claude/skills/lint"));
    const lint = scanClaudeCode(ws).items.find((i): i is SkillItem => i.kind === "skill");
    expect(lint?.name).toBe("lint");
    expect(lint?.disableOp).toBeUndefined();
  });

  it("surfaces parse warnings without throwing and never offers edits on broken files", () => {
    const ws = makeWorkspace({
      ".mcp.json": '{ "mcpServers": { "a": { "command": "x" } ',
      "~/.claude.json": '{ "mcpServers": { "b": { "command": "y" } }, }}',
    });
    const scan = scanClaudeCode(ws);
    const b = scan.items.find((i) => i.name === "b") as McpServerItem;
    expect(b.disableOp).toBeUndefined();
    expect(scan.warnings.map((w) => w.message).join("\n")).toMatch(/JSON parse error: \w+ at line 1/);
  });

  it("warns when a config is valid JSON but not an object", () => {
    const ws = makeWorkspace({ "~/.claude.json": "[1,2]" });
    const scan = scanClaudeCode(ws);
    expect(scan.items).toEqual([]);
    expect(scan.warnings[0]?.message).toBe("expected a JSON object at the top level");
  });
});
