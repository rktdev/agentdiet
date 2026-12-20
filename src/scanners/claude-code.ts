import path from "node:path";
import type { AgentScan, ContextItem, Op, ScanContext } from "../types.js";
import { AGENT_NAMES } from "../types.js";
import { asRecord, asStringArray, loadInstruction, mcpItemsFromMap, readJsonFile, ScanSink, scanSkillsDir } from "./common.js";

export function claudePaths(ctx: ScanContext) {
  const { cwd, home } = ctx;
  return {
    userState: path.join(home, ".claude.json"),
    userSettings: path.join(home, ".claude", "settings.json"),
    projectSettings: path.join(cwd, ".claude", "settings.json"),
    localSettings: path.join(cwd, ".claude", "settings.local.json"),
    projectMcp: path.join(cwd, ".mcp.json"),
    userMemory: path.join(home, ".claude", "CLAUDE.md"),
    projectMemory: path.join(cwd, "CLAUDE.md"),
    projectMemoryAlt: path.join(cwd, ".claude", "CLAUDE.md"),
    localMemory: path.join(cwd, "CLAUDE.local.md"),
    userSkills: path.join(home, ".claude", "skills"),
    projectSkills: path.join(cwd, ".claude", "skills"),
    sessionLogs: path.join(home, ".claude", "projects"),
  };
}

export function scanClaudeCode(ctx: ScanContext): AgentScan {
  const sink = new ScanSink("claude-code");
  const p = claudePaths(ctx);
  const items: ContextItem[] = [];

  const state = readJsonFile(p.userState, sink);
  const projects = asRecord(state.value?.projects);
  const projectEntry = asRecord(projects?.[ctx.cwd]);

  // MCP servers from .mcp.json can be switched off per user via disabledMcpjsonServers.
  const disabledSources: { file: string; names: string[] }[] = [];
  if (projectEntry) {
    disabledSources.push({ file: p.userState, names: asStringArray(projectEntry.disabledMcpjsonServers) });
  }
  for (const f of [p.userSettings, p.projectSettings, p.localSettings]) {
    const s = readJsonFile(f, sink);
    if (s.value) disabledSources.push({ file: f, names: asStringArray(s.value.disabledMcpjsonServers) });
  }
  const disabledIn = (name: string) => disabledSources.find((d) => d.names.includes(name));

  if (state.value) {
    items.push(
      ...mcpItemsFromMap({
        agent: "claude-code",
        scope: "user",
        source: p.userState,
        map: state.value.mcpServers,
        containerPath: ["mcpServers"],
        ctx,
        sink,
        disableOp: (name) =>
          state.editable ? { type: "json-remove", file: p.userState, path: ["mcpServers", name] } : undefined,
      }),
    );
  }
  if (projectEntry) {
    items.push(
      ...mcpItemsFromMap({
        agent: "claude-code",
        scope: "local",
        source: p.userState,
        map: projectEntry.mcpServers,
        containerPath: ["projects", ctx.cwd, "mcpServers"],
        ctx,
        sink,
        disableOp: (name) =>
          state.editable
            ? { type: "json-remove", file: p.userState, path: ["projects", ctx.cwd, "mcpServers", name] }
            : undefined,
      }),
    );
  }

  const projectMcp = readJsonFile(p.projectMcp, sink);
  if (projectMcp.value) {
    items.push(
      ...mcpItemsFromMap({
        agent: "claude-code",
        scope: "project",
        source: p.projectMcp,
        map: projectMcp.value.mcpServers,
        containerPath: ["mcpServers"],
        ctx,
        sink,
        isDisabled: (name) => disabledIn(name) !== undefined,
        // .mcp.json is usually committed; disable it for this user only via settings.local.json.
        disableOp: (name): Op => ({
          type: "json-array-add",
          file: p.localSettings,
          path: ["disabledMcpjsonServers"],
          value: name,
        }),
        enableOp: (name): Op | undefined => {
          const src = disabledIn(name);
          return src
            ? { type: "json-array-remove", file: src.file, path: src.file === p.userState ? ["projects", ctx.cwd, "disabledMcpjsonServers"] : ["disabledMcpjsonServers"], value: name }
            : undefined;
        },
      }),
    );
  }

  const seen = new Set<string>();
  const memory: [string, "user" | "project" | "local", number][] = [
    [p.userMemory, "user", 3],
    [p.projectMemory, "project", 2],
    [p.projectMemoryAlt, "project", 2],
    [p.localMemory, "local", 1],
  ];
  for (const [file, scope, rank] of memory) {
    items.push(...loadInstruction({ agent: "claude-code", scope, file, rank, ctx, sink, followImports: true }, seen));
  }

  items.push(...scanSkillsDir("claude-code", "user", p.userSkills, sink));
  if (p.projectSkills !== p.userSkills) items.push(...scanSkillsDir("claude-code", "project", p.projectSkills, sink));

  return {
    agent: "claude-code",
    displayName: AGENT_NAMES["claude-code"],
    detected: sink.files.size > 0,
    items,
    warnings: sink.warnings,
    files: [...sink.files].sort(),
    sessionLogGlobs: [p.sessionLogs],
  };
}
