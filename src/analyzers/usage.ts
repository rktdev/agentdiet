import { createReadStream, statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { isDir, walkFiles } from "../fsutil.js";
import type { AgentId, AgentScan, AgentUsage, ContextItem, ItemUsage, SessionLogInfo } from "../types.js";

export interface UsageOptions {
  days: number;
  now?: Date;
}

type Counter = Record<string, { count: number; lastUsed?: string }>;

function bump(counter: Counter, key: string, ts: unknown): void {
  if (!key) return;
  const entry = (counter[key] ??= { count: 0 });
  entry.count++;
  if (typeof ts === "string" && (!entry.lastUsed || ts > entry.lastUsed)) entry.lastUsed = ts;
}

/** Claude Code rewrites server names into tool names: `mcp__<name>__<tool>` with unsafe chars → `_`. */
export function normalizeServerName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_");
}

const SKILL_PATH_RE = /skills[\\/]+([^\\/"'\s]+)[\\/]+SKILL\.md/gi;
const COMMAND_NAME_RE = /<command-name>\/?([^<\s]+)<\/command-name>/g;

function skillNameFromInvocation(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  const trimmed = value.trim().replace(/^\//, "").split(/\s/)[0] ?? "";
  const idx = trimmed.lastIndexOf(":");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function recentLogFiles(root: string, days: number, now: Date): string[] {
  if (!isDir(root)) return [];
  const cutoff = now.getTime() - days * 86_400_000;
  return walkFiles(root, { filter: (f) => f.endsWith(".jsonl") }).filter((f) => {
    try {
      return statSync(f).mtimeMs >= cutoff;
    } catch {
      return false;
    }
  });
}

async function eachLine(file: string, fn: (line: string) => void): Promise<void> {
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.length > 0) fn(line);
  }
}

function safeParse(line: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function parseClaudeLine(line: string, mcp: Counter, skills: Counter): void {
  if (!line.includes("tool_use") && !line.includes("command-name")) return;
  const obj = safeParse(line);
  if (!obj) return;
  const ts = obj.timestamp;
  const message = obj.message as { content?: unknown } | undefined;
  const content = message?.content;
  if (typeof content === "string") {
    for (const m of content.matchAll(COMMAND_NAME_RE)) bump(skills, skillNameFromInvocation(m[1]) ?? "", ts);
    return;
  }
  if (!Array.isArray(content)) return;
  for (const part of content as Record<string, unknown>[]) {
    if (part?.type === "text" && typeof part.text === "string") {
      for (const m of part.text.matchAll(COMMAND_NAME_RE)) bump(skills, skillNameFromInvocation(m[1]) ?? "", ts);
    }
    if (part?.type !== "tool_use" || typeof part.name !== "string") continue;
    const name = part.name;
    const input = (part.input ?? {}) as Record<string, unknown>;
    if (name.startsWith("mcp__")) {
      bump(mcp, name.split("__")[1] ?? "", ts);
    } else if (name === "Skill") {
      bump(skills, skillNameFromInvocation(input.skill ?? input.command ?? input.name) ?? "", ts);
    } else {
      for (const m of JSON.stringify(input).matchAll(SKILL_PATH_RE)) bump(skills, m[1] ?? "", ts);
    }
  }
}

export function parseCodexLine(line: string, mcp: Counter, skills: Counter, seenCalls: Set<string>): void {
  if (!line.includes("function_call") && !line.includes("mcp_tool_call") && !line.includes("local_shell_call")) return;
  const obj = safeParse(line);
  if (!obj) return;
  const ts = obj.timestamp;
  const payload = (obj.payload ?? obj) as Record<string, unknown>;
  const type = payload.type;
  const callId = typeof payload.call_id === "string" ? payload.call_id : undefined;
  if (type === "mcp_tool_call_begin") {
    const server = (payload.invocation as { server?: unknown } | undefined)?.server;
    if (typeof server === "string" && !(callId && seenCalls.has(callId))) {
      if (callId) seenCalls.add(callId);
      bump(mcp, server, ts);
    }
    return;
  }
  if (type === "function_call" && typeof payload.name === "string") {
    const parts = payload.name.split("__");
    if (parts.length >= 3 && parts[0] === "mcp") {
      if (!(callId && seenCalls.has(callId))) {
        if (callId) seenCalls.add(callId);
        bump(mcp, parts[1] ?? "", ts);
      }
    } else if (parts.length === 2) {
      if (!(callId && seenCalls.has(callId))) {
        if (callId) seenCalls.add(callId);
        bump(mcp, parts[0] ?? "", ts);
      }
    }
    const args = typeof payload.arguments === "string" ? payload.arguments : JSON.stringify(payload.arguments ?? "");
    for (const m of args.matchAll(SKILL_PATH_RE)) bump(skills, m[1] ?? "", ts);
    return;
  }
  if (type === "local_shell_call") {
    for (const m of JSON.stringify(payload.action ?? "").matchAll(SKILL_PATH_RE)) bump(skills, m[1] ?? "", ts);
  }
}

const UNSUPPORTED: AgentId[] = ["cursor", "gemini-cli", "opencode"];

export async function collectUsage(scans: AgentScan[], opts: UsageOptions): Promise<Record<AgentId, AgentUsage>> {
  const now = opts.now ?? new Date();
  const out = {} as Record<AgentId, AgentUsage>;
  for (const scan of scans) {
    const mcp: Counter = {};
    const skills: Counter = {};
    const logs: SessionLogInfo = { status: "unsupported", searched: scan.sessionLogGlobs, files: 0, sessions: 0, windowDays: opts.days };
    if (!UNSUPPORTED.includes(scan.agent) && scan.sessionLogGlobs.length > 0) {
      const files = scan.sessionLogGlobs.flatMap((root) => recentLogFiles(root, opts.days, now));
      logs.files = files.length;
      logs.sessions = files.filter((f) => !f.split(path.sep).includes("subagents")).length;
      logs.status = files.length > 0 ? "found" : "none-found";
      for (const file of files) {
        if (scan.agent === "claude-code") {
          await eachLine(file, (line) => parseClaudeLine(line, mcp, skills));
        } else if (scan.agent === "codex") {
          const seen = new Set<string>();
          await eachLine(file, (line) => parseCodexLine(line, mcp, skills, seen));
        }
      }
    }
    out[scan.agent] = { agent: scan.agent, logs, mcp, skills };
  }
  return out;
}

export function usageFor(item: ContextItem, usage: AgentUsage | undefined): ItemUsage {
  if (item.kind === "instruction") return { status: "n/a", invocations: null };
  if (!usage || usage.logs.status !== "found") return { status: "unknown", invocations: null };
  const keys =
    item.kind === "mcp" ? [item.name, normalizeServerName(item.name)] : [item.name, path.basename(item.dir)];
  const counter = item.kind === "mcp" ? usage.mcp : usage.skills;
  let count = 0;
  let lastUsed: string | undefined;
  for (const key of new Set(keys)) {
    const hit = counter[key];
    if (!hit) continue;
    count += hit.count;
    if (hit.lastUsed && (!lastUsed || hit.lastUsed > lastUsed)) lastUsed = hit.lastUsed;
  }
  return { status: count > 0 ? "used" : "unused", invocations: count, ...(lastUsed ? { lastUsed } : {}) };
}

export function describeLogs(logs: SessionLogInfo): string {
  if (logs.status === "found") return `${logs.sessions} session${logs.sessions === 1 ? "" : "s"} in last ${logs.windowDays}d`;
  if (logs.status === "none-found") return "no session logs found";
  return "no session logs found (log parsing not supported for this agent)";
}
