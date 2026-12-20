import path from "node:path";
import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser";
import { estimateMcp } from "../estimate.js";
import { expandHome, isFile, isSymlink, listDirs, readText, realpathSafe, walkFiles } from "../fsutil.js";
import { exact, measure, textStats, TOKENIZER_NAME } from "../tokens.js";
import type {
  AgentId,
  InstructionItem,
  JsonPath,
  LoadMode,
  McpServerItem,
  McpTransport,
  Op,
  ParseWarning,
  ScanContext,
  Scope,
  SkillItem,
} from "../types.js";
import { fmString, parseFrontmatter } from "./frontmatter.js";

/** Collects warnings and the list of files a scanner actually read. */
export class ScanSink {
  readonly warnings: ParseWarning[] = [];
  readonly files = new Set<string>();
  constructor(readonly agent: AgentId) {}
  warn(p: string, message: string): void {
    this.warnings.push({ agent: this.agent, path: p, message });
  }
  touch(p: string): void {
    this.files.add(p);
  }
}

export function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export interface JsonRead {
  value: Record<string, unknown> | undefined;
  /** False when the file had syntax errors; such files are reported but never edited. */
  editable: boolean;
}

export function readJsonFile(p: string, sink: ScanSink): JsonRead {
  const r = readText(p);
  if (!r.ok) {
    if (!r.missing) sink.warn(p, `unreadable: ${r.error}`);
    return { value: undefined, editable: false };
  }
  sink.touch(p);
  if (r.text.trim().length === 0) return { value: {}, editable: true };
  const errors: ParseError[] = [];
  const value = parseJsonc(r.text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0) {
    const e = errors[0] as ParseError;
    sink.warn(p, `JSON parse error: ${printParseErrorCode(e.error)} at line ${lineOf(r.text, e.offset)}`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    if (errors.length === 0) sink.warn(p, "expected a JSON object at the top level");
    return { value: undefined, editable: false };
  }
  return { value: value as Record<string, unknown>, editable: errors.length === 0 };
}

export function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function itemId(agent: AgentId, kind: string, source: string, name: string): string {
  return `${agent}|${kind}|${source}|${name}`;
}

export interface McpMapOptions {
  agent: AgentId;
  scope: Scope;
  source: string;
  map: unknown;
  containerPath?: JsonPath;
  ctx: ScanContext;
  sink: ScanSink;
  isDisabled?: (name: string, entry: Record<string, unknown>) => boolean;
  disableOp?: (name: string) => Op | undefined;
  enableOp?: (name: string) => Op | undefined;
}

function entryTransport(entry: Record<string, unknown>): McpTransport {
  const type = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
  if (type === "sse") return "sse";
  if (type === "http" || type === "streamable-http" || type === "streamablehttp" || type === "remote") return "http";
  if (type === "stdio" || type === "local") return "stdio";
  if (entry.command !== undefined) return "stdio";
  if (entry.url !== undefined || entry.httpUrl !== undefined || entry.serverUrl !== undefined) return "http";
  return "unknown";
}

export function mcpItemFromEntry(
  opts: Omit<McpMapOptions, "map">,
  name: string,
  entry: Record<string, unknown>,
  enabled: boolean,
  extra: Partial<McpServerItem> = {},
): McpServerItem {
  const commandParts = Array.isArray(entry.command) ? asStringArray(entry.command) : [];
  const command = typeof entry.command === "string" ? entry.command : commandParts[0];
  const args = Array.isArray(entry.command) ? commandParts.slice(1) : asStringArray(entry.args);
  const urlValue = entry.url ?? entry.httpUrl ?? entry.serverUrl;
  const url = typeof urlValue === "string" ? urlValue : undefined;
  const { count, tools } = estimateMcp({ name, command, args, url }, opts.ctx.mcpEstimates);
  const item: McpServerItem = {
    kind: "mcp",
    id: itemId(opts.agent, "mcp", opts.source, name),
    agent: opts.agent,
    scope: opts.scope,
    name,
    source: opts.source,
    startup: count,
    enabled,
    transport: entryTransport(entry),
    estimatedTools: tools,
    rawEntry: entry,
    ...(command !== undefined ? { command: [command, ...args].join(" ") } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(opts.containerPath ? { containerPath: opts.containerPath } : {}),
    ...extra,
  };
  if (enabled) {
    const op = opts.disableOp?.(name);
    if (op) item.disableOp = op;
  } else {
    const op = opts.enableOp?.(name);
    if (op) item.enableOp = op;
  }
  return item;
}

export function mcpItemsFromMap(opts: McpMapOptions): McpServerItem[] {
  const map = asRecord(opts.map);
  if (opts.map !== undefined && !map) {
    opts.sink.warn(opts.source, "MCP server list is not an object; skipped");
    return [];
  }
  if (!map) return [];
  const items: McpServerItem[] = [];
  for (const [name, raw] of Object.entries(map)) {
    const entry = asRecord(raw);
    if (!entry) {
      opts.sink.warn(opts.source, `MCP server "${name}" is not an object; skipped`);
      continue;
    }
    const disabled =
      entry.disabled === true || entry.enabled === false || (opts.isDisabled?.(name, entry) ?? false);
    items.push(mcpItemFromEntry(opts, name, entry, !disabled));
  }
  return items;
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export function scanSkillsDir(agent: AgentId, scope: Scope, root: string, sink: ScanSink): SkillItem[] {
  const items: SkillItem[] = [];
  for (const dirName of listDirs(root)) {
    const dir = path.join(root, dirName);
    const skillFile = ["SKILL.md", "skill.md"].map((f) => path.join(dir, f)).find(isFile);
    if (!skillFile) continue;
    const r = readText(skillFile);
    if (!r.ok) {
      sink.warn(skillFile, `unreadable: ${r.error}`);
      continue;
    }
    for (const f of walkFiles(dir)) sink.touch(f);
    const fm = parseFrontmatter(r.text);
    const name = fmString(fm, "name") ?? dirName;
    const description = fmString(fm, "description") ?? "";
    if (!fm.hasFrontmatter || description.length === 0) {
      sink.warn(skillFile, "skill has no description in frontmatter; agents may skip it");
    }
    const metadata = `${name}: ${description}`;
    items.push({
      kind: "skill",
      id: itemId(agent, "skill", skillFile, name),
      agent,
      scope,
      name,
      source: skillFile,
      dir,
      description,
      enabled: true,
      startup: measure(metadata, `${TOKENIZER_NAME} count of name + description (metadata loaded at startup)`),
      onDemand: measure(fm.body, `${TOKENIZER_NAME} count of SKILL.md body (loaded on invocation)`),
      // Symlinked skills (dotfile managers, shared skill repos) are never moved: restore could not recreate the link.
      ...(isSymlink(dir) || isSymlink(skillFile) ? {} : { disableOp: { type: "remove-dir" as const, dir } }),
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Instruction files
// ---------------------------------------------------------------------------

export interface InstructionOptions {
  agent: AgentId;
  scope: Scope;
  file: string;
  rank: number;
  ctx: ScanContext;
  sink: ScanSink;
  /** Resolve `@path` imports (Claude Code and Gemini CLI memory files). */
  followImports?: boolean;
  /** Truncate the loaded text to this many bytes (Codex `project_doc_max_bytes`). */
  maxBytes?: number;
  loadMode?: LoadMode;
  loadedText?: string;
  name?: string;
  note?: string;
}

const IMPORT_RE = /(^|[\s(])@((?:~\/|\.{1,2}\/|\/)?[A-Za-z0-9_][\w.\-/]*)/g;

function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
}

export function findImports(text: string, baseDir: string, home: string): string[] {
  const found: string[] = [];
  for (const m of stripCode(text).matchAll(IMPORT_RE)) {
    const raw = (m[2] ?? "").replace(/[.,;:)]+$/, "");
    if (raw.length === 0) continue;
    const resolved = raw.startsWith("~/") || raw.startsWith("/") ? expandHome(raw, home) : path.resolve(baseDir, raw);
    if (isFile(resolved) && !found.includes(resolved)) found.push(resolved);
  }
  return found;
}

function truncateBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  return buf.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD$/, "");
}

export function loadInstruction(opts: InstructionOptions, seen = new Set<string>(), depth = 0): InstructionItem[] {
  const identity = realpathSafe(opts.file);
  if (seen.has(identity)) return [];
  const r = readText(opts.file);
  if (!r.ok) {
    if (!r.missing) opts.sink.warn(opts.file, `unreadable: ${r.error}`);
    return [];
  }
  seen.add(identity);
  opts.sink.touch(opts.file);
  let loaded = opts.loadedText ?? r.text;
  let note = opts.note;
  if (opts.maxBytes !== undefined && Buffer.byteLength(loaded, "utf8") > opts.maxBytes) {
    loaded = truncateBytes(loaded, opts.maxBytes);
    note = `truncated to ${opts.maxBytes} bytes by the agent`;
  }
  const loadMode = opts.loadMode ?? "always";
  const startup =
    loadMode === "on-demand"
      ? exact(0, "loaded on demand only (not at startup)")
      : measure(loaded, `${TOKENIZER_NAME} count of ${loadMode === "description" ? "rule description" : "file contents"}`);
  const item: InstructionItem = {
    kind: "instruction",
    id: itemId(opts.agent, "instruction", opts.file, opts.name ?? path.basename(opts.file)),
    agent: opts.agent,
    scope: opts.scope,
    name: opts.name ?? path.basename(opts.file),
    source: opts.file,
    startup,
    enabled: true,
    stats: textStats(r.text),
    loadMode,
    rank: opts.rank,
    loadedText: loadMode === "on-demand" ? "" : loaded,
    ...(note ? { note } : {}),
  };
  const out = [item];
  if (opts.followImports && depth < 5 && loadMode === "always") {
    for (const imp of findImports(r.text, path.dirname(opts.file), opts.ctx.home)) {
      for (const child of loadInstruction(
        { ...opts, file: imp, name: path.basename(imp), loadedText: undefined, note: undefined, maxBytes: undefined },
        seen,
        depth + 1,
      )) {
        out.push({ ...child, importedBy: child.importedBy ?? opts.file });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// TOML table helpers (Codex config.toml)
// ---------------------------------------------------------------------------

export function parseTomlKeyPath(header: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i] as string;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < header.length) {
        cur += header[++i];
      } else if (ch === quote) {
        quote = null;
      } else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ".") {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  parts.push(cur.trim());
  return parts;
}

export interface TomlBlock {
  start: number;
  end: number;
  keyPath: string[];
}

const HEADER_RE = /^[ \t]*\[(\[)?([^\[\]\r\n]+)\]\]?[ \t]*(?:#.*)?$/gm;

/** Moves a header start back over comment lines directly above it (no blank line in between). */
function attachLeadingComments(text: string, headerStart: number): number {
  let start = headerStart;
  while (start > 0) {
    const prevEnd = start - 1;
    const prevStart = text.lastIndexOf("\n", prevEnd - 1) + 1;
    const line = text.slice(prevStart, prevEnd);
    if (!/^[ \t]*#/.test(line)) break;
    start = prevStart;
  }
  return start;
}

/**
 * Returns every `[table]` block whose key path starts with `prefix`, as character ranges.
 * Comment lines directly above a header belong to that table.
 */
export function findTomlTables(text: string, prefix: string[]): TomlBlock[] {
  const headers: { start: number; keyPath: string[] }[] = [];
  for (const m of text.matchAll(HEADER_RE)) {
    headers.push({ start: attachLeadingComments(text, m.index ?? 0), keyPath: parseTomlKeyPath(m[2] ?? "") });
  }
  const blocks: TomlBlock[] = [];
  headers.forEach((h, i) => {
    const matches = prefix.every((p, j) => h.keyPath[j] === p);
    if (!matches) return;
    const end = i + 1 < headers.length ? (headers[i + 1] as { start: number }).start : text.length;
    blocks.push({ start: h.start, end, keyPath: h.keyPath });
  });
  return blocks;
}

export function tomlTablesText(text: string, prefix: string[]): string | undefined {
  const blocks = findTomlTables(text, prefix);
  if (blocks.length === 0) return undefined;
  return blocks.map((b) => text.slice(b.start, b.end).replace(/\s+$/, "")).join("\n\n") + "\n";
}
