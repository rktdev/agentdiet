import { describeLogs } from "../analyzers/usage.js";
import { displayPath } from "../fsutil.js";
import { projectAgent } from "../report.js";
import { describeOp } from "../trim/ops.js";
import type { ProfileChange, Profile } from "../trim/profiles.js";
import type { RestoreResult } from "../trim/restore.js";
import type { AgentReport, BackupManifest, ItemUsage, Recommendation, ScanReport, Severity, TokenCount, TrimAction } from "../types.js";
import { AGENT_NAMES, CATEGORY_LABELS } from "../types.js";
import { fmtInt, fmtK, fmtPct, fmtSavedPct, fmtWindow, pctOf } from "./numbers.js";

// ---------------------------------------------------------------------------
// Styling (respects NO_COLOR, FORCE_COLOR and non-TTY output)
// ---------------------------------------------------------------------------

export interface Style {
  bold(s: string): string;
  dim(s: string): string;
  red(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  blue(s: string): string;
  enabled: boolean;
}

export function colorEnabled(opts: { noColor?: boolean; env?: NodeJS.ProcessEnv; isTTY?: boolean }): boolean {
  const env = opts.env ?? process.env;
  if (opts.noColor) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") return true;
  return opts.isTTY ?? false;
}

export function createStyle(enabled: boolean): Style {
  const wrap = (open: number, close: number) => (s: string) => (enabled ? `\u001b[${open}m${s}\u001b[${close}m` : s);
  return {
    enabled,
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    blue: wrap(34, 39),
  };
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*m/g;
export function visibleLength(s: string): number {
  return s.replace(ANSI_RE, "").length;
}

function padEnd(s: string, width: number): string {
  return s + " ".repeat(Math.max(0, width - visibleLength(s)));
}

function padStart(s: string, width: number): string {
  return " ".repeat(Math.max(0, width - visibleLength(s))) + s;
}

function fit(s: string, width: number): string {
  return s.length <= width ? s : s.slice(0, Math.max(0, width - 1)) + "…";
}

export function bar(pct: number, width = 20): string {
  const filled = pct > 0 ? Math.max(1, Math.min(width, Math.round((pct / 100) * width))) : 0;
  return "█".repeat(filled) + "░".repeat(width - filled);
}

/** Token count with a trailing `~` marker for estimated values. */
function tok(count: TokenCount | { tokens: number; accuracy: string }, s: Style, compact = false): string {
  const n = compact ? fmtK(count.tokens) : fmtInt(count.tokens);
  return count.accuracy === "estimated" ? `${n}${s.yellow("~")}` : `${n} `;
}

function usageText(u: ItemUsage, report: AgentReport, s: Style): string {
  if (u.status === "used") return s.green(`${u.invocations} call${u.invocations === 1 ? "" : "s"}`);
  if (u.status === "unused") return s.red(`unused (0 in ${report.logs.sessions} sessions)`);
  if (u.status === "unknown") return s.dim("unknown: no session logs found");
  return s.dim("always loaded");
}

const SEVERITY_LABEL: Record<Severity, string> = { high: "HIGH", medium: "MED ", low: "LOW ", info: "INFO" };

function severity(sev: Severity, s: Style): string {
  const label = SEVERITY_LABEL[sev];
  if (sev === "high") return s.red(label);
  if (sev === "medium") return s.yellow(label);
  if (sev === "low") return s.blue(label);
  return s.dim(label);
}

// ---------------------------------------------------------------------------
// scan
// ---------------------------------------------------------------------------

export interface ScanRenderOptions {
  style: Style;
  details?: boolean;
  demoLabel?: string;
}

function header(title: string, report: { demo: boolean; cwd: string; home: string; contextWindow: number; windowDays: number; tool: { version: string } }, s: Style): string[] {
  return [
    `${s.bold("agentdiet")} ${s.dim(report.tool.version)} · ${title}${report.demo ? " " + s.blue("[DEMO]") : ""}`,
    `${s.dim("project")}  ${report.cwd}`,
    `${s.dim("home   ")}  ${report.home}`,
    `${s.dim("window ")}  ${fmtWindow(report.contextWindow)} tokens · usage from session logs in the last ${report.windowDays} days`,
  ];
}

export function renderScan(report: ScanReport, opts: ScanRenderOptions): string {
  const s = opts.style;
  const lines: string[] = [...header("startup context audit", report, s), ""];
  const where = (p: string) => displayPath(p, report.cwd, report.home);

  lines.push(
    s.dim(
      `${padEnd("AGENT", 13)}${padStart("STARTUP", 9)}  ${padEnd("% OF WINDOW", 28)}${padStart("MCP", 9)}${padStart("SKILLS", 8)}${padStart("INSTR", 8)}  SESSION LOGS`,
    ),
  );
  for (const a of report.agents) {
    if (!a.detected) {
      lines.push(`${padEnd(a.displayName, 13)}${padStart("—", 9)}  ${s.dim("not configured")}`);
      continue;
    }
    const pct = a.percentOfWindow;
    lines.push(
      `${padEnd(s.bold(a.displayName), 13)}${padStart(fmtInt(a.totals.total), 9)}  ${padStart(fmtPct(pct), 6)} ${s.red(bar(pct))} ` +
        `${padStart(fmtK(a.byCategory.mcp.total) + (a.byCategory.mcp.estimated > 0 ? s.yellow("~") : " "), 9)}` +
        `${padStart(fmtK(a.byCategory.skills.total), 7)} ${padStart(fmtK(a.byCategory.instructions.total), 7)}   ` +
        `${a.logs.status === "found" ? describeLogs(a.logs) : s.dim("no session logs found")}`,
    );
  }
  lines.push(s.dim(`${" ".repeat(13)}${s.yellow("~")} estimated: MCP tool schemas are never fetched; files are measured exactly (o200k_base)`));

  if (opts.details !== false) {
    for (const a of report.agents) {
      if (!a.detected || a.items.length === 0) continue;
      lines.push("");
      lines.push(
        `${s.bold(a.displayName)}  ${fmtInt(a.totals.total)} tokens at startup ${s.dim(`(${fmtInt(a.totals.exact)} exact + ${fmtInt(a.totals.estimated)} estimated)`)}`,
      );
      for (const kind of ["mcp", "skill", "instruction"] as const) {
        const items = a.items.filter((i) => i.kind === kind);
        if (items.length === 0) continue;
        lines.push(s.dim(`  ${padEnd(kind === "mcp" ? "MCP SERVERS" : kind === "skill" ? "SKILLS" : "INSTRUCTIONS", 38)}${padEnd("SCOPE", 9)}${padStart("TOKENS", 9)}  USAGE`));
        for (const item of items) {
          const name =
            item.kind === "instruction"
              ? (item.importedBy ? "↳ " : "") + where(item.source)
              : item.name;
          const tokens = item.enabled ? tok(item.startup, s) : s.dim("off ");
          let usage = item.enabled ? usageText(item.usage, a, s) : s.dim("disabled in config");
          if (item.kind === "instruction") {
            if (item.loadMode === "description") usage = s.dim("description only");
            else if (item.loadMode === "on-demand") usage = s.dim("on demand");
            else if (item.importedBy) usage = s.dim("imported");
            if (item.note?.startsWith("truncated")) usage += " " + s.yellow(`(${item.note})`);
          }
          const scope = item.kind === "instruction" && item.importedBy ? "import" : item.scope;
          lines.push(`  ${padEnd(fit(name, 37), 38)}${padEnd(scope, 9)}${padStart(tokens, 9)}  ${usage}`);
        }
      }
    }
  }

  const waste = report.duplicates.filter((d) => d.wastedTokens > 0 || d.kind === "cross-agent");
  if (waste.length > 0) {
    lines.push("", s.bold("DUPLICATE INSTRUCTIONS"));
    for (const d of waste.slice(0, 10)) {
      const files = [...new Set(d.locations.map((l) => where(l.file)))];
      lines.push(
        `  ${padEnd(d.kind, 12)}${padStart(fmtInt(d.tokens), 6)} tok  ${s.dim(`"${fit(d.preview, 44)}"`)}`,
        `  ${" ".repeat(24)}${s.dim(files.join(", "))}`,
      );
    }
  }

  const warnings = report.agents.flatMap((a) => a.warnings);
  if (warnings.length > 0) {
    lines.push("", s.bold(s.yellow("WARNINGS")));
    for (const w of warnings) lines.push(`  ${AGENT_NAMES[w.agent]}: ${where(w.path)}: ${w.message}`);
  }

  const auto = report.recommendations.filter((r) => r.action);
  const advisory = report.recommendations.filter((r) => !r.action);
  lines.push("", s.bold(`RECOMMENDATIONS`) + s.dim(`  ${auto.length} automatic (agentdiet trim) · ${advisory.length} advisory`));
  if (report.recommendations.length === 0) {
    lines.push(
      report.agents.some((a) => a.detected)
        ? `  ${s.green("Nothing to trim. Startup context looks lean.")}`
        : `  ${s.dim("No supported agent configuration found here or in your home directory. Try: agentdiet --demo")}`,
    );
  }
  for (const r of report.recommendations.slice(0, 30)) lines.push(renderRecommendation(r, s));
  if (report.recommendations.length > 30) lines.push(s.dim(`  … ${report.recommendations.length - 30} more (use --json for the full list)`));

  lines.push("", s.bold("PROJECTED AFTER TRIM"));
  for (const a of report.agents) {
    if (!a.detected) continue;
    const after = projectAgent(a, auto.map((r) => r.action as TrimAction)).totals.total;
    if (after === a.totals.total) continue;
    lines.push(
      `  ${padEnd(a.displayName, 13)}${padStart(fmtInt(a.totals.total), 9)} → ${padStart(fmtInt(after), 8)}  ${s.green(padEnd(`−${fmtSavedPct(pctOf(a.totals.total - after, a.totals.total))}`, 6))}  ${s.dim(`${fmtPct(a.percentOfWindow)} → ${fmtPct(pctOf(after, report.contextWindow))} of window`)}`,
    );
  }
  if (auto.length === 0) lines.push(s.dim("  no automatic changes available"));
  lines.push(
    "",
    s.dim(`Next: ${report.demo ? "agentdiet trim --demo" : "agentdiet trim"} (dry run) · --apply to write (backed up, reversible) · agentdiet card`),
  );
  return lines.join("\n") + "\n";
}

export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line.length > 0 && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line.length > 0 ? `${line} ${word}` : word;
  }
  if (line.length > 0) out.push(line);
  return out;
}

function renderRecommendation(r: Recommendation, s: Style): string {
  const amount = r.savings && r.savings.tokens > 0 ? tok(r.savings, s).trim() : "";
  const right = amount ? (r.action ? s.green(`−${amount}`) : s.dim(`${amount} at stake`)) : "";
  const detail = wrap(r.detail, 92).map((l) => `        ${s.dim(l)}`);
  const title = right ? `${padEnd(fit(r.title, 72), 73)} ${right}` : fit(r.title, 72);
  return [`  ${severity(r.severity, s)}  ${title}`, ...detail].join("\n");
}

// ---------------------------------------------------------------------------
// trim
// ---------------------------------------------------------------------------

export function renderTrimPlan(report: ScanReport, actions: TrimAction[], opts: { style: Style; stateDir: string }): string {
  const s = opts.style;
  const where = (p: string) => displayPath(p, report.cwd, report.home);
  const lines = [...header(`trim ${s.yellow("DRY RUN")} (nothing is written)`, report, s), ""];
  if (actions.length === 0) {
    lines.push(s.green("Nothing to trim."), s.dim("Items are only trimmed when session logs prove they are unused, or when named with --include."));
    return lines.join("\n") + "\n";
  }
  lines.push(s.dim(`${padStart("#", 3)}  ${padEnd("CATEGORY", 14)}${padEnd("AGENT", 12)}${padStart("TOKENS", 9)}  CHANGE`));
  actions.forEach((a, i) => {
    lines.push(`${padStart(String(i + 1), 3)}  ${padEnd(CATEGORY_LABELS[a.category], 14)}${padEnd(AGENT_NAMES[a.agent], 12)}${padStart(tok(a.tokens, s), 9)}  ${fit(a.label, 90)}`);
    lines.push(`${" ".repeat(40)}${s.dim("why: " + a.reason)}`);
    lines.push(`${" ".repeat(40)}${s.dim("op:  " + displayOp(a, where))}`);
  });
  lines.push("", s.bold("PROJECTED"));
  for (const a of report.agents) {
    const after = projectAgent(a, actions).totals.total;
    if (after === a.totals.total) continue;
    lines.push(`  ${padEnd(a.displayName, 13)}${padStart(fmtInt(a.totals.total), 9)} → ${padStart(fmtInt(after), 8)} tokens  ${s.green(`−${fmtSavedPct(pctOf(a.totals.total - after, a.totals.total))}`)}`);
  }
  lines.push(
    "",
    `Every affected file is copied to ${displayPath(opts.stateDir, report.cwd, report.home)}/backups/<id>/ with a SHA-256 manifest first.`,
    `Run with ${s.bold("--apply")} to make these changes. Undo any time with ${s.bold(`agentdiet restore --latest${report.demo ? " --demo" : ""}`)}.`,
  );
  return lines.join("\n") + "\n";
}

function displayOp(a: TrimAction, where: (p: string) => string): string {
  return describeOp(a.op, where);
}

export function renderTrimResult(before: ScanReport, after: ScanReport, manifest: BackupManifest, opts: { style: Style; stateDir: string }): string {
  const s = opts.style;
  const files = manifest.entries.length;
  const lines = [
    `${s.green("✔")} Applied ${manifest.actions.length} change${manifest.actions.length === 1 ? "" : "s"}${before.demo ? " " + s.blue("[DEMO]") : ""}`,
    `  backup  ${manifest.id}  ${s.dim(`(${files} file${files === 1 ? "" : "s"}, SHA-256 manifest in ${displayPath(opts.stateDir, before.cwd, before.home)}/backups/)`)}`,
    "",
  ];
  for (const b of before.agents) {
    const a = after.agents.find((x) => x.agent === b.agent);
    if (!a || a.totals.total === b.totals.total) continue;
    lines.push(
      `  ${padEnd(b.displayName, 13)}${padStart(fmtInt(b.totals.total), 9)} → ${padStart(fmtInt(a.totals.total), 8)} tokens  ${s.green(`−${fmtSavedPct(pctOf(b.totals.total - a.totals.total, b.totals.total))}`)}  ${s.dim("(re-measured)")}`,
    );
  }
  lines.push("", `Undo: ${s.bold(`agentdiet restore --latest${before.demo ? " --demo" : ""}`)}   Share: ${s.bold(`agentdiet card${before.demo ? " --demo" : ""}`)}`);
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// restore / backups / profiles
// ---------------------------------------------------------------------------

export function renderRestore(result: RestoreResult, s: Style): string {
  const m = result.manifest;
  return (
    [
      `${s.green("✔")} Restored backup ${m.id} ${s.dim(`(${m.kind}: ${m.label})`)}`,
      `  ${result.verified} file${result.verified === 1 ? "" : "s"} written back and verified byte-for-byte (SHA-256)`,
      ...(result.deleted.length > 0 ? [`  ${result.deleted.length} file${result.deleted.length === 1 ? "" : "s"} created by that change removed`] : []),
      `  ${s.dim(`Undo this restore: agentdiet restore ${result.undo.id}`)}`,
    ].join("\n") + "\n"
  );
}

export function renderBackups(list: BackupManifest[], s: Style): string {
  if (list.length === 0) return "No backups yet. `agentdiet trim --apply` creates one before changing anything.\n";
  const lines = [s.dim(`${padEnd("ID", 34)}${padEnd("KIND", 9)}${padStart("FILES", 6)}  ${padEnd("STATUS", 10)}LABEL`)];
  for (const m of list) {
    lines.push(`${padEnd(m.id, 34)}${padEnd(m.kind, 9)}${padStart(String(m.entries.length), 6)}  ${padEnd(m.restoredAt ? s.dim("restored") : s.green("active"), 10)}${m.label}`);
  }
  return lines.join("\n") + "\n";
}

export function renderProfiles(list: Profile[], s: Style): string {
  if (list.length === 0) return "No profiles yet. Save one with `agentdiet profile save <name>`.\n";
  const lines = [s.dim(`${padEnd("NAME", 20)}${padStart("MCP", 5)}${padStart("SKILLS", 8)}  ${padEnd("CREATED", 26)}PROJECT`)];
  for (const p of list) {
    lines.push(`${padEnd(p.name, 20)}${padStart(String(p.mcp.length), 5)}${padStart(String(p.skills.length), 8)}  ${padEnd(p.createdAt, 26)}${p.cwd}`);
  }
  return lines.join("\n") + "\n";
}

export function renderProfilePlan(profile: Profile, changes: ProfileChange[], skipped: string[], opts: { style: Style; applied: boolean; backupId?: string }): string {
  const s = opts.style;
  const lines = [
    opts.applied
      ? `${s.green("✔")} Applied profile ${s.bold(profile.name)}: ${changes.length} change${changes.length === 1 ? "" : "s"}`
      : `Profile ${s.bold(profile.name)} ${s.yellow("DRY RUN")}: ${changes.length} change${changes.length === 1 ? "" : "s"} needed`,
  ];
  for (const c of changes) lines.push(`  ${c.direction === "enable" ? s.green("+") : s.red("−")} ${c.label}`);
  for (const k of skipped) lines.push(`  ${s.yellow("!")} ${k}`);
  if (changes.length === 0) lines.push(s.dim("  Current configuration already matches this profile."));
  if (opts.applied && opts.backupId) lines.push(`  ${s.dim(`backup ${opts.backupId} · undo: agentdiet restore --latest`)}`);
  else if (!opts.applied && changes.length > 0) lines.push(`Run with ${s.bold("--apply")} to switch (backed up, reversible).`);
  return lines.join("\n") + "\n";
}
