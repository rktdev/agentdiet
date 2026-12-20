import path from "node:path";
import { expandHome, isFile, listFiles, readText } from "../fsutil.js";
import type { AgentScan, ContextItem, ScanContext, Scope } from "../types.js";
import { AGENT_NAMES } from "../types.js";
import { fmString, parseFrontmatter } from "./frontmatter.js";
import { asStringArray, loadInstruction, mcpItemsFromMap, readJsonFile, ScanSink, scanSkillsDir } from "./common.js";

export function opencodePaths(ctx: ScanContext) {
  const { cwd, home } = ctx;
  const userDir = path.join(home, ".config", "opencode");
  const pick = (dir: string) =>
    [path.join(dir, "opencode.json"), path.join(dir, "opencode.jsonc")].find(isFile) ?? path.join(dir, "opencode.json");
  return {
    userDir,
    projectDir: path.join(cwd, ".opencode"),
    userConfig: pick(userDir),
    projectConfig: pick(cwd),
    userAgents: path.join(userDir, "AGENTS.md"),
    projectAgents: path.join(cwd, "AGENTS.md"),
  };
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`);
}

/** Resolves OpenCode `instructions` entries: plain paths and `*` globs in the final segment. */
export function resolveInstructionPaths(entries: string[], baseDir: string, home: string): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    const abs = path.resolve(baseDir, expandHome(entry, home));
    if (!abs.includes("*") && !abs.includes("?")) {
      if (isFile(abs)) out.push(abs);
      continue;
    }
    const dir = path.dirname(abs);
    if (dir.includes("*")) continue;
    const re = globToRegExp(path.basename(abs));
    for (const f of listFiles(dir, (n) => re.test(n))) out.push(path.join(dir, f));
  }
  return [...new Set(out)];
}

function scanAgentDefinitions(dir: string, scope: Scope, ctx: ScanContext, sink: ScanSink, seen: Set<string>): ContextItem[] {
  const items: ContextItem[] = [];
  for (const sub of ["agent", "agents"]) {
    const d = path.join(dir, sub);
    for (const f of listFiles(d, (n) => n.endsWith(".md"))) {
      const file = path.join(d, f);
      const r = readText(file);
      if (!r.ok) continue;
      const description = fmString(parseFrontmatter(r.text), "description") ?? "";
      items.push(
        ...loadInstruction(
          {
            agent: "opencode",
            scope,
            file,
            rank: 2,
            ctx,
            sink,
            loadMode: description ? "description" : "on-demand",
            loadedText: description ? `${path.basename(f, ".md")}: ${description}` : "",
            name: `agent/${f}`,
            note: "subagent: description listed at startup",
          },
          seen,
        ),
      );
    }
  }
  return items;
}

export function scanOpenCode(ctx: ScanContext): AgentScan {
  const sink = new ScanSink("opencode");
  const p = opencodePaths(ctx);
  const items: ContextItem[] = [];
  const seen = new Set<string>();

  const configs: [string, Scope, string][] = [
    [p.userConfig, "user", p.userDir],
    [p.projectConfig, "project", ctx.cwd],
  ];
  const instructionFiles: [string, Scope][] = [];
  for (const [file, scope, baseDir] of configs) {
    if (scope === "project" && file === p.userConfig) continue;
    const cfg = readJsonFile(file, sink);
    if (!cfg.value) continue;
    items.push(
      ...mcpItemsFromMap({
        agent: "opencode",
        scope,
        source: file,
        map: cfg.value.mcp,
        containerPath: ["mcp"],
        ctx,
        sink,
        disableOp: (name) => (cfg.editable ? { type: "json-set", file, path: ["mcp", name, "enabled"], value: false } : undefined),
        enableOp: (name) => (cfg.editable ? { type: "json-set", file, path: ["mcp", name, "enabled"], value: true } : undefined),
      }),
    );
    for (const f of resolveInstructionPaths(asStringArray(cfg.value.instructions), baseDir, ctx.home)) {
      instructionFiles.push([f, scope]);
    }
  }

  items.push(...loadInstruction({ agent: "opencode", scope: "user", file: p.userAgents, rank: 3, ctx, sink }, seen));
  items.push(...loadInstruction({ agent: "opencode", scope: "project", file: p.projectAgents, rank: 2, ctx, sink }, seen));
  for (const [file, scope] of instructionFiles) {
    items.push(
      ...loadInstruction(
        { agent: "opencode", scope, file, rank: scope === "user" ? 3 : 2, ctx, sink, note: "listed in opencode.json instructions" },
        seen,
      ),
    );
  }

  for (const [dir, scope] of [
    [p.userDir, "user"],
    [p.projectDir, "project"],
  ] as const) {
    items.push(...scanSkillsDir("opencode", scope, path.join(dir, "skill"), sink));
    items.push(...scanSkillsDir("opencode", scope, path.join(dir, "skills"), sink));
    items.push(...scanAgentDefinitions(dir, scope, ctx, sink, seen));
  }

  return {
    agent: "opencode",
    displayName: AGENT_NAMES.opencode,
    detected: sink.files.size > 0,
    items,
    warnings: sink.warnings,
    files: [...sink.files].sort(),
    sessionLogGlobs: [],
  };
}
