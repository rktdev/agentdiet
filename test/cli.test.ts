import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { main, type Io } from "../src/cli.js";
import { sha256, walkFiles } from "../src/fsutil.js";
import { VERSION } from "../src/version.js";
import { makeWorkspace, skill, type Workspace } from "./helpers.js";

async function run(args: string[], ws?: Workspace, env: NodeJS.ProcessEnv = {}) {
  let stdout = "";
  let stderr = "";
  const io: Io = {
    stdout: (s) => (stdout += s),
    stderr: (s) => (stderr += s),
    env: { NO_COLOR: "1", ...(ws ? { AGENTDIET_HOME: ws.stateDir } : {}), ...env },
    cwd: ws?.cwd ?? process.cwd(),
    isTTY: false,
  };
  const wsArgs = ws ? ["--cwd", ws.cwd, "--home", ws.home] : [];
  const code = await main([...args, ...wsArgs], io);
  return { code, stdout, stderr };
}

const use = (name: string) =>
  JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { content: [{ type: "tool_use", name, input: {} }] } });

function workspace(): Workspace {
  return makeWorkspace({
    "~/.claude.json": JSON.stringify({ mcpServers: { github: { command: "github-mcp" }, notion: { command: "notion-mcp" } } }, null, 2),
    "~/.claude/skills/pdf/SKILL.md": skill("pdf", "PDF helper"),
    "~/.claude/projects/-p/a.jsonl": use("mcp__github__x") + "\n",
    "~/.claude/projects/-p/b.jsonl": "{}\n",
    "~/.claude/projects/-p/c.jsonl": "{}\n",
    "CLAUDE.md": "# Project\n\nUse pnpm.\n",
  });
}

function hashes(ws: Workspace) {
  return Object.fromEntries([ws.home, ws.cwd].flatMap((r) => walkFiles(r, { maxDepth: 32 })).map((f) => [f, sha256(readFileSync(f))]));
}

describe("cli (in-process)", () => {
  it("prints version and help", async () => {
    expect(VERSION).toBe(pkg.version);
    expect((await run(["--version"])).stdout).toBe(`${pkg.version}\n`);
    const help = await run(["--help"]);
    expect(help.stdout).toContain("npx agentdiet card");
    expect(help.code).toBe(0);
  });

  it("rejects unknown commands, flags and agents with exit code 2", async () => {
    expect((await run(["frobnicate"])).code).toBe(2);
    expect((await run(["--nope"])).code).toBe(2);
    const bad = await run(["scan", "--agent", "vim"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toMatch(/unknown agent "vim"/);
    expect((await run(["trim", "--apply", "--dry-run"], workspace())).code).toBe(2);
    expect((await run(["restore"], workspace())).stderr).toMatch(/--latest/);
  });

  it("scan defaults and emits JSON", async () => {
    const ws = workspace();
    const text = await run([], ws);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("startup context audit");
    const json = JSON.parse((await run(["scan", "--json"], ws)).stdout);
    expect(json.schemaVersion).toBe(1);
    expect(json.agents).toHaveLength(5);
    expect(json.agents[0].totals.estimated).toBeGreaterThan(0);
    const filtered = JSON.parse((await run(["--json", "--agent", "codex"], ws)).stdout);
    expect(filtered.agents.map((a: { agent: string }) => a.agent)).toEqual(["codex"]);
  });

  it("trim is a dry run by default, --apply writes, restore --latest undoes byte-for-byte", async () => {
    const ws = workspace();
    const before = hashes(ws);
    const dry = await run(["trim"], ws);
    expect(dry.stdout).toContain("DRY RUN");
    expect(dry.stdout).toContain('Disable MCP server "notion"');
    expect(hashes(ws)).toEqual(before);

    const applied = JSON.parse((await run(["trim", "--apply", "--json"], ws)).stdout);
    expect(applied.applied).toBe(true);
    expect(applied.actions.map((a: { id: string }) => a.id).sort()).toEqual(["claude-code/mcp/notion", "claude-code/skill/pdf"]);
    expect(hashes(ws)).not.toEqual(before);

    const list = await run(["restore", "--list"], ws);
    expect(list.stdout).toContain(applied.backup);
    const restored = await run(["restore", "--latest"], ws);
    expect(restored.stdout).toMatch(/verified byte-for-byte \(SHA-256\)/);
    expect(hashes(ws)).toEqual(before);
    expect((await run(["restore", "--latest"], ws)).stdout).toBe("No backup to restore.\n");
  });

  it("restore refuses drifted files without --force", async () => {
    const ws = workspace();
    await run(["trim", "--apply"], ws);
    ws.write("~/.claude.json", "{}\n");
    const r = await run(["restore", "--latest"], ws);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/--force/);
    expect((await run(["restore", "--latest", "--force"], ws)).code).toBe(0);
  });

  it("--include trims items without usage evidence; --only filters categories", async () => {
    const ws = makeWorkspace({ ".cursor/mcp.json": JSON.stringify({ mcpServers: { figma: { url: "http://x" }, github: { command: "gh" } } }) });
    expect((await run(["trim"], ws)).stdout).toContain("Nothing to trim");
    const forced = JSON.parse((await run(["trim", "--include", "figma", "--json"], ws)).stdout);
    expect(forced.actions.map((a: { id: string }) => a.id)).toEqual(["cursor/mcp/figma"]);
    const none = JSON.parse((await run(["trim", "--include", "figma", "--only", "skills", "--json"], ws)).stdout);
    expect(none.actions).toEqual([]);
    expect((await run(["trim", "--only", "bogus"], ws)).code).toBe(2);
  });

  it("profile save / list / use / delete", async () => {
    const ws = workspace();
    expect((await run(["profile", "save", "full"], ws)).stdout).toMatch(/Saved profile full: 2 MCP servers, 1 skills/);
    await run(["trim", "--apply"], ws);
    expect((await run(["profile", "list"], ws)).stdout).toContain("full");
    const dry = await run(["profile", "use", "full"], ws);
    expect(dry.stdout).toContain('+ enable MCP server "notion" (Claude Code)');
    expect(dry.stdout).toContain("DRY RUN");
    const applied = await run(["profile", "use", "full", "--apply"], ws);
    expect(applied.stdout).toContain("Applied profile");
    expect(JSON.parse(readFileSync(ws.p("~/.claude.json"), "utf8")).mcpServers.notion).toEqual({ command: "notion-mcp" });
    expect((await run(["profile", "delete", "full"], ws)).code).toBe(0);
    expect((await run(["profile", "use", "full"], ws)).stderr).toMatch(/not found/);
    expect((await run(["profile", "explode"], ws)).code).toBe(2);
  });

  it("card writes PNG and SVG, projected before apply and applied after", async () => {
    const ws = workspace();
    const png = ws.p("out/card.png");
    const res = JSON.parse((await run(["card", "--output", png, "--json"], ws)).stdout);
    expect(res).toMatchObject({ format: "png", width: 1200, height: 630, mode: "projected" });
    expect(readFileSync(png).subarray(1, 4).toString()).toBe("PNG");
    await run(["trim", "--apply"], ws);
    const svg = ws.p("out/card.svg");
    const after = JSON.parse((await run(["card", "-o", svg, "--json", "--agent", "claude-code"], ws)).stdout);
    expect(after.mode).toBe("applied");
    expect(readFileSync(svg, "utf8")).toContain("AFTER (APPLIED)");
    expect((await run(["card", "-o", ws.p("x.jpg")], ws)).code).toBe(2);
  });
});

describe("cli (built dist/cli.js)", () => {
  const dist = path.resolve(__dirname, "../dist/cli.js");
  const built = existsSync(dist);

  it.skipIf(!built)("runs as an executable with a shebang", () => {
    expect(readFileSync(dist, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
    expect(execFileSync(process.execPath, [dist, "--version"], { encoding: "utf8" })).toBe(`${pkg.version}\n`);
  });

  it.skipIf(!built)("scans a workspace end to end", () => {
    const ws = workspace();
    const r = spawnSync(process.execPath, [dist, "scan", "--json", "--cwd", ws.cwd, "--home", ws.home], {
      encoding: "utf8",
      env: { ...process.env, AGENTDIET_HOME: ws.stateDir },
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).agents[0].agent).toBe("claude-code");
  });
});
