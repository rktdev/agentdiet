import path from "node:path";
import { readText, walkFiles } from "../fsutil.js";
import type { AgentScan, ContextItem, ScanContext } from "../types.js";
import { AGENT_NAMES } from "../types.js";
import { fmString, parseFrontmatter } from "./frontmatter.js";
import { loadInstruction, mcpItemsFromMap, readJsonFile, ScanSink, scanSkillsDir } from "./common.js";

export function cursorPaths(ctx: ScanContext) {
  const { cwd, home } = ctx;
  return {
    userMcp: path.join(home, ".cursor", "mcp.json"),
    projectMcp: path.join(cwd, ".cursor", "mcp.json"),
    rulesDir: path.join(cwd, ".cursor", "rules"),
    legacyRules: path.join(cwd, ".cursorrules"),
    projectAgents: path.join(cwd, "AGENTS.md"),
    userSkills: path.join(home, ".cursor", "skills"),
    projectSkills: path.join(cwd, ".cursor", "skills"),
  };
}

export function scanCursor(ctx: ScanContext): AgentScan {
  const sink = new ScanSink("cursor");
  const p = cursorPaths(ctx);
  const items: ContextItem[] = [];

  for (const [file, scope] of [
    [p.userMcp, "user"],
    [p.projectMcp, "project"],
  ] as const) {
    if (scope === "project" && file === p.userMcp) continue;
    const cfg = readJsonFile(file, sink);
    if (!cfg.value) continue;
    items.push(
      ...mcpItemsFromMap({
        agent: "cursor",
        scope,
        source: file,
        map: cfg.value.mcpServers,
        containerPath: ["mcpServers"],
        ctx,
        sink,
        disableOp: (name) => (cfg.editable ? { type: "json-remove", file, path: ["mcpServers", name] } : undefined),
      }),
    );
  }

  const seen = new Set<string>();
  for (const file of walkFiles(p.rulesDir, { filter: (f) => f.endsWith(".mdc") || f.endsWith(".md") })) {
    const r = readText(file);
    if (!r.ok) continue;
    const fm = parseFrontmatter(r.text);
    const description = fmString(fm, "description")?.trim() ?? "";
    const alwaysApply = fm.data.alwaysApply === true;
    const loadMode = alwaysApply ? "always" : description.length > 0 ? "description" : "on-demand";
    const loadedText = alwaysApply ? fm.body : description;
    const note = alwaysApply
      ? "alwaysApply: true"
      : description
        ? "agent-requested: description only at startup"
        : "glob/manual rule: loaded on demand";
    items.push(
      ...loadInstruction(
        {
          agent: "cursor",
          scope: "project",
          file,
          rank: 2,
          ctx,
          sink,
          loadMode,
          loadedText,
          name: path.relative(p.rulesDir, file),
          note,
        },
        seen,
      ),
    );
  }
  items.push(
    ...loadInstruction(
      { agent: "cursor", scope: "project", file: p.legacyRules, rank: 1, ctx, sink, note: "legacy .cursorrules" },
      seen,
    ),
  );
  items.push(...loadInstruction({ agent: "cursor", scope: "project", file: p.projectAgents, rank: 2, ctx, sink }, seen));

  items.push(...scanSkillsDir("cursor", "user", p.userSkills, sink));
  if (p.projectSkills !== p.userSkills) items.push(...scanSkillsDir("cursor", "project", p.projectSkills, sink));

  return {
    agent: "cursor",
    displayName: AGENT_NAMES.cursor,
    detected: sink.files.size > 0,
    items,
    warnings: sink.warnings,
    files: [...sink.files].sort(),
    sessionLogGlobs: [],
  };
}
