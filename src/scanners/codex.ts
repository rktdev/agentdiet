import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { isFile, readText } from "../fsutil.js";
import type { AgentScan, ContextItem, ScanContext, Scope } from "../types.js";
import { AGENT_NAMES } from "../types.js";
import {
  asRecord,
  findTomlTables,
  loadInstruction,
  mcpItemFromEntry,
  ScanSink,
  scanSkillsDir,
  tomlTablesText,
} from "./common.js";

/** Codex stops reading project docs after this many bytes (`project_doc_max_bytes` default). */
export const CODEX_PROJECT_DOC_MAX_BYTES = 32 * 1024;

export function codexPaths(ctx: ScanContext) {
  const { cwd, home } = ctx;
  return {
    userConfig: path.join(home, ".codex", "config.toml"),
    projectConfig: path.join(cwd, ".codex", "config.toml"),
    userAgents: path.join(home, ".codex", "AGENTS.md"),
    userAgentsOverride: path.join(home, ".codex", "AGENTS.override.md"),
    projectAgents: path.join(cwd, "AGENTS.md"),
    userSkills: path.join(home, ".codex", "skills"),
    projectSkills: path.join(cwd, ".agents", "skills"),
    sessionLogs: path.join(home, ".codex", "sessions"),
  };
}

function scanConfig(file: string, scope: Scope, ctx: ScanContext, sink: ScanSink): ContextItem[] {
  const r = readText(file);
  if (!r.ok) {
    if (!r.missing) sink.warn(file, `unreadable: ${r.error}`);
    return [];
  }
  sink.touch(file);
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(r.text) as Record<string, unknown>;
  } catch (err) {
    const e = err as { line?: number; message: string };
    sink.warn(file, `TOML parse error${e.line ? ` at line ${e.line}` : ""}: ${e.message.split("\n")[0]}`);
    return [];
  }
  const servers = asRecord(doc.mcp_servers);
  if (!servers) return [];
  const items: ContextItem[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const hasHeader = findTomlTables(r.text, ["mcp_servers", name]).some((b) => b.keyPath.length === 2);
    const rawToml = tomlTablesText(r.text, ["mcp_servers", name]);
    items.push(
      mcpItemFromEntry(
        {
          agent: "codex",
          scope,
          source: file,
          ctx,
          sink,
          disableOp: () => (hasHeader ? { type: "toml-remove-table", file, table: ["mcp_servers", name] } : undefined),
        },
        name,
        entry,
        entry.enabled !== false,
        rawToml ? { rawToml } : {},
      ),
    );
  }
  return items;
}

export function scanCodex(ctx: ScanContext): AgentScan {
  const sink = new ScanSink("codex");
  const p = codexPaths(ctx);
  const items: ContextItem[] = [];

  items.push(...scanConfig(p.userConfig, "user", ctx, sink));
  if (p.projectConfig !== p.userConfig) items.push(...scanConfig(p.projectConfig, "project", ctx, sink));

  const seen = new Set<string>();
  const userDoc = isFile(p.userAgentsOverride) ? p.userAgentsOverride : p.userAgents;
  items.push(...loadInstruction({ agent: "codex", scope: "user", file: userDoc, rank: 3, ctx, sink }, seen));
  items.push(
    ...loadInstruction(
      { agent: "codex", scope: "project", file: p.projectAgents, rank: 2, ctx, sink, maxBytes: CODEX_PROJECT_DOC_MAX_BYTES },
      seen,
    ),
  );

  items.push(...scanSkillsDir("codex", "user", p.userSkills, sink));
  items.push(...scanSkillsDir("codex", "project", p.projectSkills, sink));

  return {
    agent: "codex",
    displayName: AGENT_NAMES.codex,
    detected: sink.files.size > 0,
    items,
    warnings: sink.warnings,
    files: [...sink.files].sort(),
    sessionLogGlobs: [p.sessionLogs],
  };
}
