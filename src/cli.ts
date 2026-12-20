#!/usr/bin/env node
import { realpathSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { buildCardModel, CARD_HEIGHT, CARD_WIDTH, renderCardPng, renderCardSvg } from "./card/render.js";
import { materializeDemo } from "./demo/fixture.js";
import { parseEstimateOverrides } from "./estimate.js";
import { publicReport, toJson } from "./format/json.js";
import { fmtInt, fmtK } from "./format/numbers.js";
import {
  colorEnabled,
  createStyle,
  renderBackups,
  renderProfilePlan,
  renderProfiles,
  renderRestore,
  renderScan,
  renderTrimPlan,
  renderTrimResult,
  type Style,
} from "./format/terminal.js";
import { buildReport, DEFAULTS, heaviestAgent, reportActions, summarize, type ReportOptions } from "./report.js";
import { listBackups, resolveStateDir } from "./trim/backup.js";
import { applyProfile, deleteProfile, listProfiles, loadProfile, planProfile, ProfileError, saveProfile } from "./trim/profiles.js";
import { latestRestorable, resolveBackup, restoreBackup, RestoreError } from "./trim/restore.js";
import { applyTrim, ApplyError, selectActions } from "./trim/trimmer.js";
import type { AgentId, CardSummary, Category, ScanReport } from "./types.js";
import { AGENT_IDS, AGENT_NAMES, CATEGORIES } from "./types.js";
import { VERSION } from "./version.js";

export interface Io {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  isTTY: boolean;
}

class UsageError extends Error {
  override name = "UsageError";
}

const HELP = `agentdiet ${VERSION}
Audit and reversibly trim the startup context of coding agents.
100% local: reads config files and session logs, never launches MCP servers, never phones home.

Usage
  npx agentdiet [scan]                 audit startup tokens per agent (default)
  npx agentdiet trim [--apply]         preview (default) or apply trimming of dead weight
  npx agentdiet restore --latest       undo the last change, verified byte-for-byte (SHA-256)
  npx agentdiet restore <id> | --list  restore a specific backup / list backups
  npx agentdiet profile save <name>    snapshot enabled MCP servers and skills
  npx agentdiet profile use <name>     switch to a profile (dry run; add --apply)
  npx agentdiet profile list | delete <name>
  npx agentdiet card [-o card.png]     render a 1200x630 before/after share card (.png or .svg)

Options
  --demo                 run against a bundled sample workspace (output labeled [DEMO])
  --json                 machine-readable output
  --agent <id>           limit to agents (repeatable or comma-separated): ${AGENT_IDS.join(", ")}
                         for card: one agent or "all" (default: heaviest agent)
  --only <cats>          trim only these categories: mcp, skills, instructions
  --include <name>       trim this MCP server/skill even without usage evidence (repeatable)
  --days <n>             session-log window for usage analysis (default ${DEFAULTS.days})
  --min-sessions <n>     sessions required before an item is called unused (default ${DEFAULTS.minSessions})
  --context-window <n>   context window size for percentages (default ${DEFAULTS.contextWindow})
  --mcp-estimate <s=n>   override the token estimate of an MCP server (repeatable)
  --cwd <dir>            project directory to scan (default: current directory)
  --home <dir>           home directory to scan (default: $HOME)
  -o, --output <file>    card output path (default: ./agentdiet-card.png)
  --scale <n>            card PNG pixel density (default 1 = 1200x630)
  --force                restore even if files changed after the backup
  --no-color             disable colors (NO_COLOR is respected too)
  -h, --help             show this help
  -v, --version          show the version

State (backups, profiles) lives in ~/.agentdiet (override with AGENTDIET_HOME).
`;

const OPTIONS = {
  demo: { type: "boolean" },
  "demo-reset": { type: "boolean" },
  json: { type: "boolean" },
  agent: { type: "string", multiple: true },
  only: { type: "string", multiple: true },
  include: { type: "string", multiple: true },
  days: { type: "string" },
  "min-sessions": { type: "string" },
  "context-window": { type: "string" },
  "mcp-estimate": { type: "string", multiple: true },
  cwd: { type: "string" },
  home: { type: "string" },
  output: { type: "string", short: "o" },
  scale: { type: "string" },
  apply: { type: "boolean" },
  "dry-run": { type: "boolean" },
  latest: { type: "boolean" },
  list: { type: "boolean" },
  force: { type: "boolean" },
  "no-color": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} satisfies ParseArgsConfig["options"];

type Values = ReturnType<typeof parse>["values"];

function parse(argv: string[]) {
  return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
}

function intOption(v: string | undefined, name: string, min: number): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`--${name} must be an integer >= ${min}`);
  return n;
}

function splitList(values: string[] | undefined): string[] {
  return (values ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
}

function parseAgents(values: string[] | undefined, allowAll = false): (AgentId | "all")[] | undefined {
  const list = splitList(values);
  if (list.length === 0) return undefined;
  for (const a of list) {
    if (!(AGENT_IDS as readonly string[]).includes(a) && !(allowAll && a === "all")) {
      throw new UsageError(`unknown agent "${a}" (expected one of: ${AGENT_IDS.join(", ")}${allowAll ? ", all" : ""})`);
    }
  }
  return list as (AgentId | "all")[];
}

interface Context {
  values: Values;
  io: Io;
  style: Style;
  reportOptions: ReportOptions;
  stateDir: string;
  demo: boolean;
}

function makeContext(values: Values, io: Io): Context {
  const demo = values.demo === true;
  const home = path.resolve(io.cwd, values.home ?? io.env.HOME ?? os.homedir());
  let cwd = path.resolve(io.cwd, values.cwd ?? io.cwd);
  let scanHome = home;
  let stateDir = resolveStateDir(home, io.env);
  if (demo) {
    if (values.cwd || values.home) throw new UsageError("--demo cannot be combined with --cwd or --home");
    const ws = materializeDemo({ reset: values["demo-reset"] === true });
    cwd = ws.cwd;
    scanHome = ws.home;
    stateDir = ws.stateDir;
  }
  const days = intOption(values.days, "days", 1);
  const minSessions = intOption(values["min-sessions"], "min-sessions", 1);
  const contextWindow = intOption(values["context-window"], "context-window", 1000);
  const reportOptions: ReportOptions = {
    cwd,
    home: scanHome,
    demo,
    mcpEstimates: parseEstimateOverrides(values["mcp-estimate"] ?? []),
    include: splitList(values.include),
    ...(days !== undefined ? { days } : {}),
    ...(minSessions !== undefined ? { minSessions } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
  };
  const style = createStyle(colorEnabled({ noColor: values["no-color"] === true, env: io.env, isTTY: io.isTTY }));
  return { values, io, style, reportOptions, stateDir, demo };
}

/** All agents are always scanned (duplicate-removal safety depends on who else reads a file); --agent filters output. */
function filterReport(report: ScanReport, agents: AgentId[] | undefined): ScanReport {
  if (!agents) return report;
  return {
    ...report,
    agents: report.agents.filter((a) => agents.includes(a.agent)),
    recommendations: report.recommendations.filter((r) => !r.agent || agents.includes(r.agent)),
    duplicates: report.duplicates.filter((d) => d.locations.some((l) => agents.includes(l.agent))),
  };
}

async function cmdScan(c: Context): Promise<number> {
  const agents = parseAgents(c.values.agent)?.filter((a): a is AgentId => a !== "all");
  const report = filterReport((await buildReport(c.reportOptions)).report, agents);
  c.io.stdout(c.values.json ? toJson(publicReport(report)) : renderScan(report, { style: c.style }));
  return 0;
}

async function cmdTrim(c: Context): Promise<number> {
  if (c.values.apply && c.values["dry-run"]) throw new UsageError("--apply and --dry-run are mutually exclusive");
  const only = splitList(c.values.only);
  for (const cat of only) {
    if (!(CATEGORIES as readonly string[]).includes(cat)) throw new UsageError(`unknown category "${cat}" (expected mcp, skills, instructions)`);
  }
  const built = await buildReport(c.reportOptions);
  const agents = parseAgents(c.values.agent)?.filter((a): a is AgentId => a !== "all");
  const actions = selectActions(reportActions(built.report), {
    ...(only.length > 0 ? { only: only as Category[] } : {}),
    ...(agents ? { agents } : {}),
  });
  if (!c.values.apply) {
    if (c.values.json) {
      c.io.stdout(
        toJson({
          dryRun: true,
          demo: built.report.demo,
          actions: actions.map((a) => ({ id: a.id, agent: a.agent, category: a.category, label: a.label, reason: a.reason, tokens: a.tokens })),
          before: built.report.totals,
          projected: built.report.projected,
        }),
      );
    } else c.io.stdout(renderTrimPlan(built.report, actions, { style: c.style, stateDir: c.stateDir }));
    return 0;
  }
  if (actions.length === 0) {
    c.io.stdout(c.values.json ? toJson({ applied: false, actions: [] }) : "Nothing to trim.\n");
    return 0;
  }
  const { manifest, before, after } = await applyTrim(built, actions, c.reportOptions, c.stateDir);
  if (c.values.json) {
    c.io.stdout(toJson({ applied: true, demo: before.demo, backup: manifest.id, files: manifest.entries.length, actions: manifest.actions, before: before.totals, after: after.totals }));
  } else c.io.stdout(renderTrimResult(before, after, manifest, { style: c.style, stateDir: c.stateDir }));
  return 0;
}

function cmdRestore(c: Context, positionals: string[]): number {
  if (c.values.list) {
    const list = listBackups(c.stateDir);
    c.io.stdout(
      c.values.json
        ? toJson(list.map((m) => ({ id: m.id, kind: m.kind, label: m.label, createdAt: m.createdAt, files: m.entries.length, restoredAt: m.restoredAt ?? null })))
        : renderBackups(list, c.style),
    );
    return 0;
  }
  const id = positionals[0];
  if (id && c.values.latest) throw new UsageError("pass either a backup id or --latest, not both");
  const manifest = id ? resolveBackup(c.stateDir, id) : c.values.latest ? latestRestorable(c.stateDir) : undefined;
  if (!manifest) {
    if (!id && !c.values.latest) throw new UsageError("specify a backup id or --latest (see: agentdiet restore --list)");
    c.io.stdout("No backup to restore.\n");
    return 0;
  }
  const result = restoreBackup(c.stateDir, manifest, { force: c.values.force === true });
  c.io.stdout(
    c.values.json
      ? toJson({ restored: manifest.id, verified: result.verified, deleted: result.deleted, undo: result.undo.id })
      : renderRestore(result, c.style),
  );
  return 0;
}

function cmdProfile(c: Context, positionals: string[]): number {
  const [action, name] = positionals;
  const ctx = { cwd: c.reportOptions.cwd, home: c.reportOptions.home, mcpEstimates: c.reportOptions.mcpEstimates ?? {} };
  const need = () => {
    if (!name) throw new UsageError(`profile ${action} needs a name`);
    return name;
  };
  switch (action) {
    case "save": {
      const p = saveProfile(c.stateDir, need(), ctx);
      c.io.stdout(c.values.json ? toJson({ saved: p.name, mcp: p.mcp.length, skills: p.skills.length }) : `Saved profile ${c.style.bold(p.name)}: ${p.mcp.length} MCP servers, ${p.skills.length} skills enabled.\n`);
      return 0;
    }
    case "list":
    case undefined: {
      const list = listProfiles(c.stateDir);
      c.io.stdout(c.values.json ? toJson(list.map((p) => ({ name: p.name, createdAt: p.createdAt, cwd: p.cwd, mcp: p.mcp.length, skills: p.skills.length }))) : renderProfiles(list, c.style));
      return 0;
    }
    case "use":
    case "apply": {
      const profile = loadProfile(c.stateDir, need());
      if (c.values.apply) {
        const { manifest, changes, skipped } = applyProfile(c.stateDir, profile, ctx);
        c.io.stdout(
          c.values.json
            ? toJson({ applied: true, profile: profile.name, backup: manifest.id, changes: changes.map((x) => x.label), skipped })
            : renderProfilePlan(profile, changes, skipped, { style: c.style, applied: true, backupId: manifest.id }),
        );
      } else {
        const { changes, skipped } = planProfile(profile, ctx);
        c.io.stdout(c.values.json ? toJson({ dryRun: true, profile: profile.name, changes: changes.map((x) => x.label), skipped }) : renderProfilePlan(profile, changes, skipped, { style: c.style, applied: false }));
      }
      return 0;
    }
    case "delete":
    case "rm": {
      deleteProfile(c.stateDir, need());
      c.io.stdout(c.values.json ? toJson({ deleted: name }) : `Deleted profile ${name}.\n`);
      return 0;
    }
    default:
      throw new UsageError(`unknown profile action "${action}" (expected save, list, use, delete)`);
  }
}

async function cmdCard(c: Context): Promise<number> {
  const agents = parseAgents(c.values.agent, true);
  if (agents && agents.length > 1) throw new UsageError("card takes a single --agent (or --agent all)");
  const built = await buildReport(c.reportOptions);
  const report = built.report;
  const latest = latestRestorable(c.stateDir, { cwd: report.cwd, home: report.home });
  const trimSummary = latest?.kind === "trim" ? latest.summary : undefined;
  const heaviestBeforeTrim = trimSummary
    ? AGENT_IDS.filter((a) => trimSummary[a]).sort((a, b) => (trimSummary[b]?.before.totals.total ?? 0) - (trimSummary[a]?.before.totals.total ?? 0))[0]
    : undefined;
  const agent = agents?.[0] ?? heaviestBeforeTrim ?? heaviestAgent(report);
  const applied = trimSummary?.[agent];
  const summary: CardSummary = applied ?? summarize(report, reportActions(report), agent);
  const mode = applied ? "applied" : "projected";
  const output = path.resolve(c.io.cwd, c.values.output ?? "agentdiet-card.png");
  const ext = path.extname(output).toLowerCase();
  if (ext !== ".png" && ext !== ".svg") throw new UsageError("--output must end in .png or .svg");
  const scale = c.values.scale ? Number(c.values.scale) : 1;
  if (!Number.isFinite(scale) || scale <= 0 || scale > 4) throw new UsageError("--scale must be between 0 and 4");
  const svg = renderCardSvg(buildCardModel(summary, { demo: report.demo, mode }));
  mkdirSync(path.dirname(output), { recursive: true });
  if (ext === ".svg") writeFileSync(output, svg);
  else {
    let png: Buffer;
    try {
      png = await renderCardPng(svg, scale);
    } catch (err) {
      throw new Error(`PNG rendering is unavailable on this platform (${(err as Error).message}); use --output card.svg`);
    }
    writeFileSync(output, png);
  }
  const before = summary.before.totals.total;
  const after = summary.after.totals.total;
  const who = agent === "all" ? "All agents" : AGENT_NAMES[agent];
  if (c.values.json) {
    c.io.stdout(toJson({ output, format: ext.slice(1), width: Math.round(CARD_WIDTH * (ext === ".png" ? scale : 1)), height: Math.round(CARD_HEIGHT * (ext === ".png" ? scale : 1)), mode, demo: report.demo, summary }));
  } else {
    c.io.stdout(
      `${c.style.green("✔")} Wrote ${output} ${c.style.dim(`(${CARD_WIDTH * (ext === ".png" ? scale : 1)}x${CARD_HEIGHT * (ext === ".png" ? scale : 1)} ${ext.slice(1).toUpperCase()})`)}${report.demo ? " " + c.style.blue("[DEMO]") : ""}\n` +
        `  ${who}: ${fmtInt(before)} → ${fmtInt(after)} startup tokens (${fmtK(before - after)} saved, ${mode})\n`,
    );
  }
  return 0;
}

export async function main(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parse(argv);
  } catch (err) {
    io.stderr(`agentdiet: ${(err as Error).message}\nRun "agentdiet --help" for usage.\n`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (values.help) {
    io.stdout(HELP);
    return 0;
  }
  const [command = "scan", ...rest] = positionals;
  try {
    const c = makeContext(values, io);
    switch (command) {
      case "scan":
        return await cmdScan(c);
      case "trim":
        return await cmdTrim(c);
      case "restore":
        return cmdRestore(c, rest);
      case "profile":
      case "profiles":
        return cmdProfile(c, rest);
      case "card":
        return await cmdCard(c);
      case "help":
        io.stdout(HELP);
        return 0;
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(`agentdiet: ${err.message}\nRun "agentdiet --help" for usage.\n`);
      return 2;
    }
    if (err instanceof RestoreError) {
      io.stderr(`agentdiet: ${err.message}\n${err.details.map((d) => `  ${d}\n`).join("")}`);
      return 1;
    }
    if (err instanceof ApplyError || err instanceof ProfileError) {
      io.stderr(`agentdiet: ${err.message}\n`);
      return 1;
    }
    io.stderr(`agentdiet: ${(err as Error).stack ?? String(err)}\n`);
    return 1;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  const code = await main(process.argv.slice(2), {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    env: process.env,
    cwd: process.cwd(),
    isTTY: process.stdout.isTTY === true,
  });
  process.exitCode = code;
}
