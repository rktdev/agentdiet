import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isDir } from "../../src/fsutil.js";
import { applyProfile, deleteProfile, listProfiles, loadProfile, planProfile, ProfileError, saveProfile } from "../../src/trim/profiles.js";
import { restoreBackup } from "../../src/trim/restore.js";
import { runChangeSet } from "../../src/trim/trimmer.js";
import { makeWorkspace, skill } from "../helpers.js";

function fixture() {
  return makeWorkspace({
    "~/.claude.json": JSON.stringify({ mcpServers: { github: { command: "gh" }, notion: { command: "notion" } } }, null, 2),
    ".mcp.json": JSON.stringify({ mcpServers: { postgres: { command: "pg" } } }),
    "~/.codex/config.toml": '[mcp_servers.linear]\ncommand = "linear"\n',
    "opencode.json": JSON.stringify({ mcp: { memory: { type: "local", command: ["mem"] } } }),
    "~/.claude/skills/pdf/SKILL.md": skill("pdf", "PDF helper"),
  });
}

describe("profiles", () => {
  it("saves, lists, loads and deletes profiles", () => {
    const ws = fixture();
    const p = saveProfile(ws.stateDir, "full", ws);
    expect(p.mcp.map((m) => m.name).sort()).toEqual(["github", "linear", "memory", "notion", "postgres"]);
    expect(p.skills.map((s) => s.name)).toEqual(["pdf"]);
    expect(listProfiles(ws.stateDir).map((x) => x.name)).toEqual(["full"]);
    expect(loadProfile(ws.stateDir, "full").createdAt).toBe(p.createdAt);
    expect(() => saveProfile(ws.stateDir, "../evil", ws)).toThrow(ProfileError);
    deleteProfile(ws.stateDir, "full");
    expect(listProfiles(ws.stateDir)).toEqual([]);
    expect(() => loadProfile(ws.stateDir, "full")).toThrow(/not found/);
  });

  it("switches between a lean and a full profile in both directions", () => {
    const ws = fixture();
    saveProfile(ws.stateDir, "full", ws);
    const claudeJsonFull = readFileSync(ws.p("~/.claude.json"), "utf8");

    runChangeSet({
      stateDir: ws.stateDir,
      kind: "trim",
      label: "manual",
      cwd: ws.cwd,
      home: ws.home,
      actions: [],
      ops: [
        { type: "json-remove", file: ws.p("~/.claude.json"), path: ["mcpServers", "notion"] },
        { type: "json-array-add", file: ws.p(".claude/settings.local.json"), path: ["disabledMcpjsonServers"], value: "postgres" },
        { type: "toml-remove-table", file: ws.p("~/.codex/config.toml"), table: ["mcp_servers", "linear"] },
        { type: "json-set", file: ws.p("opencode.json"), path: ["mcp", "memory", "enabled"], value: false },
        { type: "remove-dir", dir: ws.p("~/.claude/skills/pdf") },
      ],
    });
    saveProfile(ws.stateDir, "lean", ws);
    expect(planProfile(loadProfile(ws.stateDir, "lean"), ws).changes).toEqual([]);

    const plan = planProfile(loadProfile(ws.stateDir, "full"), ws);
    expect(plan.changes.map((c) => c.label).sort()).toEqual([
      'enable MCP server "linear" (Codex CLI)',
      'enable MCP server "memory" (OpenCode)',
      'enable MCP server "notion" (Claude Code)',
      'enable MCP server "postgres" (Claude Code)',
      'restore skill "pdf" (Claude Code)',
    ]);
    const applied = applyProfile(ws.stateDir, loadProfile(ws.stateDir, "full"), ws);
    expect(applied.manifest.kind).toBe("profile");
    expect(JSON.parse(readFileSync(ws.p("~/.claude.json"), "utf8")).mcpServers).toEqual(JSON.parse(claudeJsonFull).mcpServers);
    expect(readFileSync(ws.p("~/.codex/config.toml"), "utf8")).toContain("[mcp_servers.linear]");
    expect(JSON.parse(readFileSync(ws.p("opencode.json"), "utf8")).mcp.memory.enabled).toBe(true);
    expect(JSON.parse(readFileSync(ws.p(".claude/settings.local.json"), "utf8")).disabledMcpjsonServers).toEqual([]);
    expect(isDir(ws.p("~/.claude/skills/pdf"))).toBe(true);
    expect(planProfile(loadProfile(ws.stateDir, "full"), ws).changes).toEqual([]);

    applyProfile(ws.stateDir, loadProfile(ws.stateDir, "lean"), ws);
    expect(isDir(ws.p("~/.claude/skills/pdf"))).toBe(false);
    expect(Object.keys(JSON.parse(readFileSync(ws.p("~/.claude.json"), "utf8")).mcpServers)).toEqual(["github"]);

    // Applying a profile is itself reversible.
    const undo = restoreBackup(ws.stateDir, applyProfile(ws.stateDir, loadProfile(ws.stateDir, "full"), ws).manifest);
    expect(undo.verified).toBeGreaterThan(0);
    expect(isDir(ws.p("~/.claude/skills/pdf"))).toBe(false);
  });

  it("only touches user-scope items when applied from another project", () => {
    const ws = fixture();
    saveProfile(ws.stateDir, "full", ws);
    const other = { ...ws, cwd: ws.p("../other") };
    const plan = planProfile(loadProfile(ws.stateDir, "full"), other);
    expect(plan.changes).toEqual([]);
  });
});
