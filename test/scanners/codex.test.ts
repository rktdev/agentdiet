import { describe, expect, it } from "vitest";
import { findTomlTables, parseTomlKeyPath, tomlTablesText } from "../../src/scanners/common.js";
import { CODEX_PROJECT_DOC_MAX_BYTES, scanCodex } from "../../src/scanners/codex.js";
import type { InstructionItem, McpServerItem, SkillItem } from "../../src/types.js";
import { makeWorkspace, skill } from "../helpers.js";

const CONFIG = `model = "gpt-5"

# Docs lookups
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]

[mcp_servers.linear]
command = "npx"
args = ["-y", "mcp-remote", "https://mcp.linear.app/sse"]

[mcp_servers.linear.env]
LINEAR_TOKEN = "x"

[mcp_servers."old server"]
command = "old"
enabled = false

[profiles.fast]
model = "gpt-5-mini"
`;

describe("Codex CLI scanner", () => {
  it("parses mcp_servers tables, honours enabled = false and captures raw TOML", () => {
    const ws = makeWorkspace({ "~/.codex/config.toml": CONFIG });
    const mcp = scanCodex(ws).items.filter((i): i is McpServerItem => i.kind === "mcp");
    expect(mcp.map((m) => [m.name, m.enabled])).toEqual([
      ["context7", true],
      ["linear", true],
      ["old server", false],
    ]);
    const linear = mcp[1] as McpServerItem;
    expect(linear.disableOp).toEqual({ type: "toml-remove-table", file: ws.p("~/.codex/config.toml"), table: ["mcp_servers", "linear"] });
    expect(linear.rawToml).toContain("[mcp_servers.linear.env]");
    expect(linear.rawToml).not.toContain("profiles");
    expect(linear.estimatedTools).toBe(20);
  });

  it("reports TOML syntax errors as warnings", () => {
    const ws = makeWorkspace({ "~/.codex/config.toml": "[mcp_servers.x\ncommand = 1" });
    const scan = scanCodex(ws);
    expect(scan.items).toEqual([]);
    expect(scan.warnings[0]?.message).toMatch(/TOML parse error/);
  });

  it("loads AGENTS.md at user and project scope and applies the 32 KiB project cap", () => {
    const big = "word ".repeat(10_000);
    const ws = makeWorkspace({ "~/.codex/AGENTS.md": "Global rules.\n", "AGENTS.md": big });
    const instr = scanCodex(ws).items.filter((i): i is InstructionItem => i.kind === "instruction");
    expect(instr.map((i) => i.scope)).toEqual(["user", "project"]);
    const project = instr[1] as InstructionItem;
    expect(Buffer.byteLength(project.loadedText)).toBe(CODEX_PROJECT_DOC_MAX_BYTES);
    expect(project.stats.bytes).toBe(50_000);
    expect(project.note).toMatch(/truncated/);
  });

  it("prefers AGENTS.override.md in ~/.codex", () => {
    const ws = makeWorkspace({ "~/.codex/AGENTS.md": "base", "~/.codex/AGENTS.override.md": "override" });
    const instr = scanCodex(ws).items.filter((i) => i.kind === "instruction");
    expect(instr.map((i) => i.name)).toEqual(["AGENTS.override.md"]);
  });

  it("finds skills in ~/.codex/skills and .agents/skills", () => {
    const ws = makeWorkspace({
      "~/.codex/skills/sql/SKILL.md": skill("sql", "Write SQL"),
      ".agents/skills/deploy/SKILL.md": skill("deploy", "Deploy the app"),
    });
    const skills = scanCodex(ws).items.filter((i): i is SkillItem => i.kind === "skill");
    expect(skills.map((s) => `${s.scope}:${s.name}`)).toEqual(["user:sql", "project:deploy"]);
  });
});

describe("TOML table helpers", () => {
  it("parses quoted key paths", () => {
    expect(parseTomlKeyPath(' mcp_servers . "a.b" .env')).toEqual(["mcp_servers", "a.b", "env"]);
  });

  it("finds a table and its subtables only", () => {
    const blocks = findTomlTables(CONFIG, ["mcp_servers", "linear"]);
    expect(blocks.map((b) => b.keyPath.join("."))).toEqual(["mcp_servers.linear", "mcp_servers.linear.env"]);
    expect(tomlTablesText(CONFIG, ["mcp_servers", "nope"])).toBeUndefined();
  });
});
