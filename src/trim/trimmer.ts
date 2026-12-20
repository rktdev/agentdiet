import { buildReport, summarize, type BuiltReport, type ReportOptions } from "../report.js";
import type { AgentId, BackupManifest, CardSummary, Category, Op, ScanReport, TrimAction } from "../types.js";
import { AGENT_IDS } from "../types.js";
import { createBackup, recordAfterState, writeManifest } from "./backup.js";
import { applyOp, opPaths, orderOps, validateEditedFiles } from "./ops.js";
import { restoreBackup } from "./restore.js";

export interface SelectOptions {
  only?: Category[];
  agents?: AgentId[];
}

export function selectActions(actions: TrimAction[], opts: SelectOptions = {}): TrimAction[] {
  return actions.filter(
    (a) => (!opts.only || opts.only.includes(a.category)) && (!opts.agents || opts.agents.includes(a.agent)),
  );
}

export interface ChangeSet {
  stateDir: string;
  kind: BackupManifest["kind"];
  label: string;
  cwd: string;
  home: string;
  ops: Op[];
  actions: BackupManifest["actions"];
}

export class ApplyError extends Error {
  constructor(
    message: string,
    readonly rolledBack: boolean,
  ) {
    super(message);
    this.name = "ApplyError";
  }
}

/**
 * The only code path that writes to agent config: back up every affected file (SHA-256 manifest),
 * apply the ops, re-validate edited configs, and roll back automatically if anything fails.
 */
export function runChangeSet(cs: ChangeSet): BackupManifest {
  const ops = orderOps(cs.ops);
  const paths = ops.flatMap(opPaths);
  const { manifest } = createBackup(cs.stateDir, {
    kind: cs.kind,
    label: cs.label,
    cwd: cs.cwd,
    home: cs.home,
    paths,
    actions: cs.actions,
  });
  try {
    for (const op of ops) applyOp(op);
    validateEditedFiles(ops);
  } catch (err) {
    let rolledBack = false;
    try {
      restoreBackup(cs.stateDir, manifest, { force: true });
      rolledBack = true;
    } catch {
      rolledBack = false;
    }
    throw new ApplyError(
      `${(err as Error).message}${rolledBack ? " — all changes were rolled back" : ` — rollback failed; run: agentdiet restore ${manifest.id} --force`}`,
      rolledBack,
    );
  }
  return recordAfterState(cs.stateDir, manifest);
}

export interface TrimResult {
  manifest: BackupManifest;
  before: ScanReport;
  after: ScanReport;
}

export async function applyTrim(
  built: BuiltReport,
  actions: TrimAction[],
  reportOptions: ReportOptions,
  stateDir: string,
): Promise<TrimResult> {
  const before = built.report;
  const manifest = runChangeSet({
    stateDir,
    kind: "trim",
    label: `trim ${actions.length} item(s)`,
    cwd: before.cwd,
    home: before.home,
    ops: actions.map((a) => a.op),
    actions: actions.map((a) => ({
      id: a.id,
      label: a.label,
      category: a.category,
      agent: a.agent,
      tokens: a.tokens.tokens,
      accuracy: a.tokens.accuracy,
    })),
  });
  const { report: after } = await buildReport(reportOptions);
  const summary: Partial<Record<AgentId | "all", CardSummary>> = { all: summarize(before, actions, "all", after) };
  for (const agent of AGENT_IDS) {
    if (before.agents.some((a) => a.agent === agent)) summary[agent] = summarize(before, actions, agent, after);
  }
  manifest.summary = summary;
  writeManifest(stateDir, manifest);
  return { manifest, before, after };
}
