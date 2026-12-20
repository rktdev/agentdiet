import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sha256, walkFiles } from "../../src/fsutil.js";
import { buildReport, reportActions } from "../../src/report.js";
import { listBackups, loadBackup, resolveStateDir, verifyBackup } from "../../src/trim/backup.js";
import { latestRestorable, resolveBackup, restoreBackup, RestoreError } from "../../src/trim/restore.js";
import { applyTrim, ApplyError, runChangeSet, selectActions } from "../../src/trim/trimmer.js";
import { makeWorkspace, skill, type Workspace } from "../helpers.js";

const BLOCK = "Always run the full test suite with `npm test` before committing, and never push directly to main.";
const use = (name: string) =>
  JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { content: [{ type: "tool_use", name, input: {} }] } });

function fixture(): Workspace {
  return makeWorkspace({
    "~/.claude.json": JSON.stringify(
      {
        numStartups: 42,
        mcpServers: { github: { command: "github-mcp" }, notion: { command: "notion-mcp" } },
        projects: {},
      },
      null,
      2,
    ),
    ".mcp.json": JSON.stringify({ mcpServers: { postgres: { command: "pg-mcp" } } }, null, 2),
    "~/.claude/CLAUDE.md": `# Me\n\n${BLOCK}\n`,
    "CLAUDE.md": `# Repo\n\n${BLOCK}\n\nProject specific notes about the build pipeline and deploys.\n`,
    "~/.claude/skills/pdf/SKILL.md": skill("pdf", "PDF helper"),
    "~/.claude/skills/pdf/scripts/extract.py": "print('hi')\n",
    "~/.claude/skills/release/SKILL.md": skill("release", "Release notes"),
    "~/.codex/config.toml": '[mcp_servers.linear]\ncommand = "linear"\n\n[mcp_servers.context7]\ncommand = "npx context7"\n',
    "~/.claude/projects/-p/s1.jsonl": [use("mcp__github__x"), use("Skill")].join("\n") + "\n",
    "~/.claude/projects/-p/s2.jsonl": JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "release" } }] } }) + "\n",
    "~/.claude/projects/-p/s3.jsonl": "{}\n",
    "~/.codex/sessions/2026/12/01/rollout-1.jsonl": JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "context7__docs", arguments: "{}", call_id: "1" } }) + "\n",
    "~/.codex/sessions/2026/12/01/rollout-2.jsonl": "{}\n",
    "~/.codex/sessions/2026/12/01/rollout-3.jsonl": "{}\n",
  });
}

function treeHashes(ws: Workspace): Record<string, string> {
  const out: Record<string, string> = {};
  for (const root of [ws.home, ws.cwd]) {
    for (const f of walkFiles(root, { maxDepth: 32 })) out[path.relative(ws.root, f)] = sha256(readFileSync(f));
  }
  return out;
}

async function trimAll(ws: Workspace) {
  const opts = { cwd: ws.cwd, home: ws.home };
  const built = await buildReport(opts);
  const actions = reportActions(built.report);
  return { built, actions, result: await applyTrim(built, actions, opts, ws.stateDir) };
}

describe("trim → restore cycle", () => {
  it("plans the expected actions", async () => {
    const ws = fixture();
    const { report } = await buildReport({ cwd: ws.cwd, home: ws.home });
    expect(reportActions(report).map((a) => a.id).sort()).toEqual([
      "claude-code/dup/" + reportActions(report).find((a) => a.category === "instructions")!.id.split("/")[2] + "/CLAUDE.md",
      "claude-code/mcp/notion",
      "claude-code/mcp/postgres",
      "claude-code/skill/pdf",
      "codex/mcp/linear",
    ]);
    expect(selectActions(reportActions(report), { only: ["mcp"], agents: ["codex"] }).map((a) => a.id)).toEqual(["codex/mcp/linear"]);
  });

  it("applies every action, re-measures, and restores byte-for-byte", async () => {
    const ws = fixture();
    const before = treeHashes(ws);
    const { result } = await trimAll(ws);

    const claudeJson = JSON.parse(readFileSync(ws.p("~/.claude.json"), "utf8"));
    expect(Object.keys(claudeJson.mcpServers)).toEqual(["github"]);
    expect(claudeJson.numStartups).toBe(42);
    expect(JSON.parse(readFileSync(ws.p(".claude/settings.local.json"), "utf8"))).toEqual({ disabledMcpjsonServers: ["postgres"] });
    expect(readFileSync(ws.p("~/.codex/config.toml"), "utf8")).toBe('[mcp_servers.context7]\ncommand = "npx context7"\n');
    expect(readFileSync(ws.p("CLAUDE.md"), "utf8")).not.toContain(BLOCK);
    expect(walkFiles(ws.p("~/.claude/skills")).map((f) => path.relative(ws.home, f))).toEqual([".claude/skills/release/SKILL.md"]);

    const claudeBefore = result.before.agents.find((a) => a.agent === "claude-code")!;
    const claudeAfter = result.after.agents.find((a) => a.agent === "claude-code")!;
    expect(claudeAfter.totals.total).toBeLessThan(claudeBefore.totals.total);
    expect(result.manifest.summary?.["claude-code"]?.trimmed).toEqual({ mcp: 2, skills: 1, instructions: 1 });
    expect(result.manifest.summary?.all?.after.totals.total).toBe(result.after.totals.total);

    const m = loadBackup(ws.stateDir, result.manifest.id)!;
    expect(verifyBackup(ws.stateDir, m)).toEqual([]);
    expect(m.entries.find((e) => e.path === ws.p(".claude/settings.local.json"))?.existed).toBe(false);
    expect(m.entries.every((e) => e.afterSha256 !== undefined)).toBe(true);

    const latest = latestRestorable(ws.stateDir, { cwd: ws.cwd, home: ws.home })!;
    expect(latest.id).toBe(result.manifest.id);
    const restored = restoreBackup(ws.stateDir, latest);
    expect(restored.deleted).toEqual([ws.p(".claude/settings.local.json")]);
    expect(restored.verified).toBe(m.entries.filter((e) => e.existed).length);
    expect(treeHashes(ws)).toEqual(before);
    expect(latestRestorable(ws.stateDir)).toBeUndefined();

    // The restore itself is undoable.
    const undo = listBackups(ws.stateDir).find((b) => b.kind === "restore")!;
    expect(undo.restoredFrom).toBe(result.manifest.id);
    restoreBackup(ws.stateDir, undo);
    expect(JSON.parse(readFileSync(ws.p("~/.claude.json"), "utf8")).mcpServers).toEqual({ github: { command: "github-mcp" } });
  });

  it("refuses to restore over files edited after the trim unless forced", async () => {
    const ws = fixture();
    const { result } = await trimAll(ws);
    writeFileSync(ws.p("CLAUDE.md"), "edited by hand\n");
    expect(() => restoreBackup(ws.stateDir, result.manifest)).toThrow(RestoreError);
    try {
      restoreBackup(ws.stateDir, result.manifest);
    } catch (err) {
      expect((err as RestoreError).details).toEqual([ws.p("CLAUDE.md")]);
    }
    restoreBackup(ws.stateDir, result.manifest, { force: true });
    expect(readFileSync(ws.p("CLAUDE.md"), "utf8")).toContain(BLOCK);
  });

  it("refuses to restore from a corrupted backup", async () => {
    const ws = fixture();
    const { result } = await trimAll(ws);
    const entry = result.manifest.entries.find((e) => e.existed)!;
    writeFileSync(path.join(ws.stateDir, "backups", result.manifest.id, entry.blob!), "tampered");
    expect(() => restoreBackup(ws.stateDir, result.manifest)).toThrow(/corrupted/);
  });

  it("rolls back automatically when an op fails midway", () => {
    const ws = fixture();
    const before = treeHashes(ws);
    expect(() =>
      runChangeSet({
        stateDir: ws.stateDir,
        kind: "trim",
        label: "t",
        cwd: ws.cwd,
        home: ws.home,
        actions: [],
        ops: [
          { type: "json-remove", file: ws.p("~/.claude.json"), path: ["mcpServers", "github"] },
          { type: "toml-remove-table", file: ws.p("~/.codex/config.toml"), table: ["mcp_servers", "missing"] },
        ],
      }),
    ).toThrow(ApplyError);
    expect(treeHashes(ws)).toEqual(before);
  });

  it("resolves backups by id prefix and uses AGENTDIET_HOME", async () => {
    const ws = fixture();
    const { result } = await trimAll(ws);
    expect(resolveBackup(ws.stateDir, result.manifest.id.slice(0, 19)).id).toBe(result.manifest.id);
    expect(() => resolveBackup(ws.stateDir, "nope")).toThrow(/no backup/);
    expect(resolveStateDir("/h", {})).toBe("/h/.agentdiet");
    expect(resolveStateDir("/h", { AGENTDIET_HOME: "/x/state" })).toBe("/x/state");
  });
});
