import path from "node:path";
import type { AgentScan, ContextItem, ScanContext } from "../types.js";
import { AGENT_NAMES } from "../types.js";
import { asRecord, asStringArray, loadInstruction, mcpItemsFromMap, readJsonFile, ScanSink } from "./common.js";

export function geminiPaths(ctx: ScanContext) {
  const { cwd, home } = ctx;
  return {
    userSettings: path.join(home, ".gemini", "settings.json"),
    projectSettings: path.join(cwd, ".gemini", "settings.json"),
    userDir: path.join(home, ".gemini"),
    projectDir: cwd,
  };
}

function contextFileNames(settings: Record<string, unknown> | undefined): string[] {
  const fromContext = asRecord(settings?.context)?.fileName;
  const value = fromContext ?? settings?.contextFileName;
  if (typeof value === "string" && value.length > 0) return [value];
  const list = asStringArray(value);
  return list.length > 0 ? list : [];
}

export function scanGeminiCli(ctx: ScanContext): AgentScan {
  const sink = new ScanSink("gemini-cli");
  const p = geminiPaths(ctx);
  const items: ContextItem[] = [];

  const user = readJsonFile(p.userSettings, sink);
  const project = p.projectSettings === p.userSettings ? { value: undefined, editable: false } : readJsonFile(p.projectSettings, sink);
  const excluded = new Set([
    ...asStringArray(asRecord(user.value?.mcp)?.excluded),
    ...asStringArray(asRecord(project.value?.mcp)?.excluded),
  ]);

  for (const [file, scope, cfg] of [
    [p.userSettings, "user", user],
    [p.projectSettings, "project", project],
  ] as const) {
    if (!cfg.value) continue;
    items.push(
      ...mcpItemsFromMap({
        agent: "gemini-cli",
        scope,
        source: file,
        map: cfg.value.mcpServers,
        containerPath: ["mcpServers"],
        ctx,
        sink,
        isDisabled: (name) => excluded.has(name),
        disableOp: (name) => (cfg.editable ? { type: "json-remove", file, path: ["mcpServers", name] } : undefined),
      }),
    );
  }

  const names = contextFileNames(project.value).length > 0 ? contextFileNames(project.value) : contextFileNames(user.value);
  const fileNames = names.length > 0 ? names : ["GEMINI.md"];
  const seen = new Set<string>();
  for (const name of fileNames) {
    items.push(
      ...loadInstruction(
        { agent: "gemini-cli", scope: "user", file: path.join(p.userDir, name), rank: 3, ctx, sink, followImports: true },
        seen,
      ),
    );
  }
  for (const name of fileNames) {
    items.push(
      ...loadInstruction(
        { agent: "gemini-cli", scope: "project", file: path.join(p.projectDir, name), rank: 2, ctx, sink, followImports: true },
        seen,
      ),
    );
  }

  return {
    agent: "gemini-cli",
    displayName: AGENT_NAMES["gemini-cli"],
    detected: sink.files.size > 0,
    items,
    warnings: sink.warnings,
    files: [...sink.files].sort(),
    sessionLogGlobs: [],
  };
}
