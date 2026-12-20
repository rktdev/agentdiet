import type { AgentId, AgentScan, ScanContext } from "../types.js";
import { AGENT_IDS } from "../types.js";
import { scanClaudeCode } from "./claude-code.js";
import { scanCodex } from "./codex.js";
import { scanCursor } from "./cursor.js";
import { scanGeminiCli } from "./gemini-cli.js";
import { scanOpenCode } from "./opencode.js";

export const SCANNERS: Record<AgentId, (ctx: ScanContext) => AgentScan> = {
  "claude-code": scanClaudeCode,
  codex: scanCodex,
  cursor: scanCursor,
  "gemini-cli": scanGeminiCli,
  opencode: scanOpenCode,
};

/** Drops items that two scan roots resolved to the same file (e.g. when cwd is $HOME). */
function dedupeItems(scan: AgentScan): AgentScan {
  const seen = new Set<string>();
  const items = scan.items.filter((item) => {
    const key = `${item.kind}|${item.source}|${item.name}|${item.kind === "mcp" ? JSON.stringify(item.containerPath) : ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...scan, items };
}

export function scanAgents(ctx: ScanContext, agents: readonly AgentId[] = AGENT_IDS): AgentScan[] {
  return agents.map((agent) => dedupeItems(SCANNERS[agent](ctx)));
}

export { scanClaudeCode, scanCodex, scanCursor, scanGeminiCli, scanOpenCode };
