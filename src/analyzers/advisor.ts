import path from "node:path";
import { displayPath } from "../fsutil.js";
import { exact } from "../tokens.js";
import type {
  AgentId,
  AgentScan,
  AgentUsage,
  ContextItem,
  DuplicateGroup,
  McpServerItem,
  Recommendation,
  Severity,
  SkillItem,
  TrimAction,
} from "../types.js";
import { AGENT_NAMES } from "../types.js";
import { planBlockRemovals } from "./duplicates.js";
import { usageFor } from "./usage.js";

export interface AdvisorOptions {
  cwd: string;
  home: string;
  /** Minimum sessions in the window before an item with zero invocations is called unused. */
  minSessions: number;
  /** Item names or ids to trim regardless of usage evidence (`trim --include`). */
  include: string[];
}

/** Always-loaded instruction files above this size get a "split it up" recommendation. */
export const LARGE_INSTRUCTION_TOKENS = 4000;
export const LARGE_ALWAYS_RULE_TOKENS = 1000;

function severityFor(tokens: number): Severity {
  if (tokens >= 5000) return "high";
  if (tokens >= 1000) return "medium";
  return "low";
}

function slug(s: string): string {
  return s.replace(/[^A-Za-z0-9._/-]+/g, "-");
}

function matchesInclude(item: ContextItem, include: string[]): boolean {
  return include.some((sel) => sel === item.name || sel === item.id || sel === `${item.agent}:${item.name}`);
}

export function advise(
  scans: AgentScan[],
  usage: Record<AgentId, AgentUsage>,
  duplicates: DuplicateGroup[],
  opts: AdvisorOptions,
): Recommendation[] {
  const recs: Recommendation[] = [];
  const usedIds = new Set<string>();
  const uniqueId = (base: string) => {
    let id = slug(base);
    for (let n = 2; usedIds.has(id); n++) id = `${slug(base)}-${n}`;
    usedIds.add(id);
    return id;
  };
  const where = (p: string) => displayPath(p, opts.cwd, opts.home);

  for (const scan of scans) {
    const agentUsage = usage[scan.agent];
    const logs = agentUsage?.logs;
    const enoughSessions = logs?.status === "found" && logs.sessions >= opts.minSessions;

    for (const item of scan.items) {
      if (!item.enabled || item.kind === "instruction") continue;
      const u = usageFor(item, agentUsage);
      const forced = matchesInclude(item, opts.include);
      const disableOp = (item as McpServerItem | SkillItem).disableOp;
      const label = item.kind === "mcp" ? `MCP server "${item.name}"` : `skill "${item.name}"`;
      const category = item.kind === "mcp" ? "mcp" : "skills";
      const unusedConfirmed = u.status === "unused" && enoughSessions;

      if ((unusedConfirmed || forced) && disableOp) {
        const reason = forced
          ? "included via --include"
          : `0 invocations in ${logs?.sessions} sessions over ${logs?.windowDays}d`;
        const action: TrimAction = {
          id: uniqueId(`${scan.agent}/${item.kind}/${item.name}`),
          agent: scan.agent,
          category,
          itemId: item.id,
          label: `${item.kind === "mcp" ? "Disable" : "Stash"} ${label} (${item.scope}, ${where(item.source)})`,
          reason,
          tokens: item.startup,
          op: disableOp,
        };
        recs.push({
          id: action.id,
          severity: severityFor(item.startup.tokens),
          agent: scan.agent,
          category,
          title: `${forced ? "Trim" : "Unused"} ${label} in ${AGENT_NAMES[scan.agent]}`,
          detail: `${reason}. ${item.kind === "mcp" ? "Removing it frees its tool schemas from every session." : "Its metadata is listed in every session."}`,
          savings: item.startup,
          action,
        });
        continue;
      }
      if (u.status === "unused" && !enoughSessions && logs?.status === "found") {
        recs.push({
          id: uniqueId(`${scan.agent}/${item.kind}/${item.name}/few-sessions`),
          severity: "info",
          agent: scan.agent,
          category,
          title: `${label} unused so far in ${AGENT_NAMES[scan.agent]}`,
          detail: `Only ${logs.sessions} session(s) in the window; need ${opts.minSessions} before agentdiet calls it unused. Use \`trim --include ${item.name}\` to trim anyway.`,
          savings: item.startup,
        });
      } else if (u.status === "unknown" && item.kind === "mcp" && item.startup.tokens >= 5000) {
        recs.push({
          id: uniqueId(`${scan.agent}/mcp/${item.name}/unverified`),
          severity: "info",
          agent: scan.agent,
          category: "mcp",
          title: `Cannot verify usage of MCP server "${item.name}" in ${AGENT_NAMES[scan.agent]}`,
          detail: `No session logs found, so usage is unknown (not zero). It costs ~${item.startup.tokens.toLocaleString("en-US")} tokens (estimated) per session; if you rarely use it, run \`agentdiet trim --include ${item.name} --agent ${scan.agent}\`.`,
          savings: item.startup,
        });
      }
    }

    // Two differently named MCP entries launching the same server load the same tools twice.
    const byTarget = new Map<string, McpServerItem[]>();
    for (const item of scan.items) {
      if (item.kind !== "mcp" || !item.enabled) continue;
      const target = item.url ?? item.command;
      if (!target) continue;
      byTarget.set(target, [...(byTarget.get(target) ?? []), item]);
    }
    for (const [target, list] of byTarget) {
      const names = [...new Set(list.map((i) => i.name))];
      if (names.length < 2) continue;
      recs.push({
        id: uniqueId(`${scan.agent}/mcp/duplicate/${names.join("+")}`),
        severity: "medium",
        agent: scan.agent,
        category: "mcp",
        title: `Same MCP server configured twice in ${AGENT_NAMES[scan.agent]}: ${names.map((n) => `"${n}"`).join(", ")}`,
        detail: `Both entries launch \`${target}\`, so its tools are loaded once per entry. Keep one.`,
        savings: list[1]?.startup ?? exact(0, ""),
      });
    }

    for (const item of scan.items) {
      if (item.kind !== "instruction" || !item.enabled) continue;
      if (item.note?.startsWith("truncated")) {
        recs.push({
          id: uniqueId(`${scan.agent}/instructions/truncated/${path.basename(item.source)}`),
          severity: "medium",
          agent: scan.agent,
          category: "instructions",
          title: `${where(item.source)} is cut off by ${AGENT_NAMES[scan.agent]}`,
          detail: `${item.stats.bytes.toLocaleString("en-US")} bytes exceeds the agent's limit, so the tail is silently ignored. Move reference material into skills or docs.`,
        });
      } else if (item.loadMode === "always" && item.agent === "cursor" && item.note === "alwaysApply: true" && item.startup.tokens >= LARGE_ALWAYS_RULE_TOKENS) {
        recs.push({
          id: uniqueId(`cursor/instructions/always-rule/${item.name}`),
          severity: "medium",
          agent: "cursor",
          category: "instructions",
          title: `Cursor rule ${item.name} is always applied (${item.startup.tokens.toLocaleString("en-US")} tokens)`,
          detail: "Give it a description or globs instead of alwaysApply so it only loads when relevant.",
          savings: item.startup,
        });
      } else if (item.loadMode === "always" && item.startup.tokens >= LARGE_INSTRUCTION_TOKENS) {
        recs.push({
          id: uniqueId(`${scan.agent}/instructions/large/${path.basename(item.source)}`),
          severity: "low",
          agent: scan.agent,
          category: "instructions",
          title: `${where(item.source)} loads ${item.startup.tokens.toLocaleString("en-US")} tokens into every ${AGENT_NAMES[scan.agent]} session`,
          detail: "Move rarely needed sections into a skill (loaded on demand) to keep startup lean.",
          savings: item.startup,
        });
      }
    }
  }

  const removals = planBlockRemovals(duplicates, scans);
  for (const group of duplicates) {
    if (group.wastedTokens === 0 || removals.some((r) => r.group === group)) continue;
    const files = [...new Set(group.locations.map((l) => l.file))];
    recs.push({
      id: uniqueId(`dup/${group.hash.slice(0, 8)}/manual`),
      severity: "low",
      category: "instructions",
      title: `Duplicate instructions loaded twice; needs a manual fix`,
      detail: `A ${group.tokens}-token block ("${group.preview.slice(0, 48)}…") is in ${files.map(where).join(" and ")}. Removing either copy would hide it from another agent that reads only that file, so agentdiet leaves it alone.`,
      savings: exact(group.wastedTokens, "o200k_base count of the duplicated block"),
    });
  }

  for (const removal of removals) {
    const { group, location } = removal;
    const pos = (l: { file: string; offset: number }) => `${l.file}@${l.offset}`;
    const kept =
      group.locations.find((l) => l.agent === location.agent && l.file === location.file && pos(l) !== pos(location)) ??
      group.locations.find((l) => l.agent === location.agent && pos(l) !== pos(location));
    const sameFile = kept?.file === location.file;
    const agents = removal.agents.map((a) => AGENT_NAMES[a]).join(", ");
    const action: TrimAction = {
      id: uniqueId(`${location.agent}/dup/${group.hash.slice(0, 8)}/${path.basename(location.file)}`),
      agent: location.agent,
      category: "instructions",
      itemId: location.itemId,
      label: `Remove duplicate block from ${where(location.file)} ("${group.preview.slice(0, 48)}${group.preview.length > 48 ? "…" : ""}")`,
      reason: `${sameFile ? "repeated in the same file" : `also in ${kept ? where(kept.file) : "another loaded file"}`}; loaded twice by ${agents}`,
      tokens: exact(group.tokens, "o200k_base count of the duplicated block"),
      op: removal.op,
    };
    recs.push({
      id: action.id,
      severity: severityFor(group.tokens),
      agent: location.agent,
      category: "instructions",
      title: `Duplicate instructions loaded twice (${sameFile ? "same file" : "cross-scope"})`,
      detail: action.reason,
      savings: action.tokens,
      action,
    });
  }

  for (const group of duplicates) {
    if (group.kind !== "cross-agent") continue;
    const files = [...new Set(group.locations.map((l) => l.file))];
    if (files.length < 2) continue;
    recs.push({
      id: uniqueId(`overlap/${group.hash.slice(0, 8)}`),
      severity: "info",
      category: "instructions",
      title: `Same instructions maintained in ${files.length} files`,
      detail: `${files.map(where).join(", ")} share a ${group.tokens}-token block ("${group.preview.slice(0, 48)}…"). No per-session waste, but they drift apart. Keep it in AGENTS.md and import it (\`@AGENTS.md\` in CLAUDE.md, \`context.fileName\` in Gemini CLI).`,
    });
  }

  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2, info: 3 };
  return recs.sort((a, b) => order[a.severity] - order[b.severity] || (b.savings?.tokens ?? 0) - (a.savings?.tokens ?? 0));
}
