import { advise } from "./analyzers/advisor.js";
import { findDuplicates } from "./analyzers/duplicates.js";
import { collectUsage, usageFor } from "./analyzers/usage.js";
import { scanAgents } from "./scanners/index.js";
import { addToTotals, subtractTotals, sumTotals, zeroTotals } from "./tokens.js";
import type {
  AgentId,
  AgentReport,
  AgentScan,
  CardSummary,
  Category,
  ScanReport,
  TokenTotals,
  TrimAction,
} from "./types.js";
import { AGENT_IDS, AGENT_NAMES, itemCategory } from "./types.js";
import { VERSION } from "./version.js";

export interface ReportOptions {
  cwd: string;
  home: string;
  mcpEstimates?: Record<string, number>;
  days?: number;
  minSessions?: number;
  contextWindow?: number;
  include?: string[];
  agents?: readonly AgentId[];
  demo?: boolean;
  now?: Date;
}

export const DEFAULTS = { days: 30, minSessions: 3, contextWindow: 200_000 } as const;

export function emptyByCategory(): Record<Category, TokenTotals> {
  return { mcp: zeroTotals(), skills: zeroTotals(), instructions: zeroTotals() };
}

export interface BuiltReport {
  report: ScanReport;
  scans: AgentScan[];
}

export async function buildReport(opts: ReportOptions): Promise<BuiltReport> {
  const days = opts.days ?? DEFAULTS.days;
  const minSessions = opts.minSessions ?? DEFAULTS.minSessions;
  const contextWindow = opts.contextWindow ?? DEFAULTS.contextWindow;
  const ctx = { cwd: opts.cwd, home: opts.home, mcpEstimates: opts.mcpEstimates ?? {} };
  const scans = scanAgents(ctx, opts.agents ?? AGENT_IDS);
  const usage = await collectUsage(scans, { days, ...(opts.now ? { now: opts.now } : {}) });
  const duplicates = findDuplicates(scans);
  const recommendations = advise(scans, usage, duplicates, {
    cwd: opts.cwd,
    home: opts.home,
    minSessions,
    include: opts.include ?? [],
  });

  const agents: AgentReport[] = scans.map((scan) => {
    const byCategory = emptyByCategory();
    const totals = zeroTotals();
    for (const item of scan.items) {
      if (!item.enabled) continue;
      addToTotals(byCategory[itemCategory(item)], item.startup);
      addToTotals(totals, item.startup);
    }
    const u = usage[scan.agent];
    return {
      agent: scan.agent,
      displayName: AGENT_NAMES[scan.agent],
      detected: scan.detected,
      totals,
      byCategory,
      contextWindow,
      percentOfWindow: (totals.total / contextWindow) * 100,
      items: scan.items.map((item) => ({ ...item, usage: usageFor(item, u) })),
      logs: u?.logs ?? { status: "unsupported", searched: [], files: 0, sessions: 0, windowDays: days },
      warnings: scan.warnings,
    };
  });

  const actions = recommendations.flatMap((r) => (r.action ? [r.action] : []));
  const totals = sumTotals(agents.map((a) => a.totals));
  const after = sumTotals(agents.map((a) => projectAgent(a, actions).totals));
  const report: ScanReport = {
    schemaVersion: 1,
    tool: { name: "agentdiet", version: VERSION },
    generatedAt: (opts.now ?? new Date()).toISOString(),
    demo: opts.demo ?? false,
    cwd: opts.cwd,
    home: opts.home,
    contextWindow,
    windowDays: days,
    minSessions,
    agents,
    duplicates,
    recommendations,
    totals,
    projected: { totals: after, savings: subtractTotals(totals, after), actions: actions.length },
  };
  return { report, scans };
}

export function reportActions(report: ScanReport): TrimAction[] {
  return report.recommendations.flatMap((r) => (r.action ? [r.action] : []));
}

/** Projects an agent's startup totals after the given actions run (exact numbers come from a re-scan after apply). */
export function projectAgent(
  agent: AgentReport,
  actions: TrimAction[],
): { totals: TokenTotals; byCategory: Record<Category, TokenTotals> } {
  const byCategory = emptyByCategory();
  for (const c of Object.keys(byCategory) as Category[]) byCategory[c] = { ...agent.byCategory[c] };
  const loads = new Set(
    agent.items.filter((i) => i.kind === "instruction" && i.loadMode === "always" && i.enabled).map((i) => i.source),
  );
  const subtract = (c: Category, tokens: number, accuracy: "exact" | "estimated") => {
    const t = byCategory[c];
    t[accuracy] = Math.max(0, t[accuracy] - tokens);
    t.total = t.exact + t.estimated;
  };
  for (const action of actions) {
    if (action.op.type === "remove-block") {
      if (loads.has(action.op.file)) subtract("instructions", action.tokens.tokens, "exact");
    } else if (action.agent === agent.agent) {
      subtract(action.category, action.tokens.tokens, action.tokens.accuracy);
    }
  }
  return { totals: sumTotals(Object.values(byCategory)), byCategory };
}

function countTrimmed(actions: TrimAction[]): Record<Category, number> {
  const out: Record<Category, number> = { mcp: 0, skills: 0, instructions: 0 };
  for (const a of actions) out[a.category]++;
  return out;
}

/** Before/after numbers for one agent (or all agents summed) — the data behind the share card. */
export function summarize(
  report: ScanReport,
  actions: TrimAction[],
  agent: AgentId | "all",
  afterReport?: ScanReport,
): CardSummary {
  const pick = (r: ScanReport) => (agent === "all" ? r.agents : r.agents.filter((a) => a.agent === agent));
  const beforeAgents = pick(report);
  const sumCats = (list: { byCategory: Record<Category, TokenTotals> }[]) => {
    const out = emptyByCategory();
    for (const c of Object.keys(out) as Category[]) out[c] = sumTotals(list.map((a) => a.byCategory[c]));
    return out;
  };
  const beforeCats = sumCats(beforeAgents);
  const afterList = afterReport ? pick(afterReport) : beforeAgents.map((a) => projectAgent(a, actions));
  const afterCats = sumCats(afterList);
  const relevant = agent === "all" ? actions : actions.filter((a) => a.agent === agent || affectsAgent(a, beforeAgents));
  return {
    agent,
    before: { totals: sumTotals(Object.values(beforeCats)), byCategory: beforeCats },
    after: { totals: sumTotals(Object.values(afterCats)), byCategory: afterCats },
    trimmed: countTrimmed(relevant),
    contextWindow: report.contextWindow,
  };
}

function affectsAgent(action: TrimAction, agents: AgentReport[]): boolean {
  if (action.op.type !== "remove-block") return false;
  const file = action.op.file;
  return agents.some((a) => a.items.some((i) => i.kind === "instruction" && i.source === file));
}

/** The agent with the heaviest startup context, used as the default card subject. */
export function heaviestAgent(report: ScanReport): AgentId {
  const sorted = [...report.agents].sort((a, b) => b.totals.total - a.totals.total);
  return sorted[0]?.agent ?? "claude-code";
}
