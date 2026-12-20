export const AGENT_IDS = ["claude-code", "codex", "cursor", "gemini-cli", "opencode"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const AGENT_NAMES: Record<AgentId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  cursor: "Cursor",
  "gemini-cli": "Gemini CLI",
  opencode: "OpenCode",
};

/** `user` = $HOME-level config, `project` = shared files in <cwd>, `local` = per-user files scoped to <cwd>. */
export type Scope = "user" | "project" | "local";

export type Category = "mcp" | "skills" | "instructions";
export const CATEGORIES: readonly Category[] = ["mcp", "skills", "instructions"];
export const CATEGORY_LABELS: Record<Category, string> = {
  mcp: "MCP servers",
  skills: "Skills",
  instructions: "Instructions",
};

/**
 * `exact`: counted with the local o200k_base tokenizer on the actual bytes that are injected.
 * `estimated`: derived from a heuristic (MCP tool schemas are never fetched; servers are never launched).
 */
export type TokenAccuracy = "exact" | "estimated";

export interface TokenCount {
  tokens: number;
  accuracy: TokenAccuracy;
  /** Human-readable explanation of how the number was produced. */
  basis: string;
}

/** A token total split by accuracy so exact and estimated numbers are never silently blended. */
export interface TokenTotals {
  exact: number;
  estimated: number;
  total: number;
}

export interface TextStats {
  bytes: number;
  lines: number;
  tokens: number;
}

// ---------------------------------------------------------------------------
// Reversible operations. Every change agentdiet makes is expressed as one of these.
// ---------------------------------------------------------------------------

export type JsonPath = (string | number)[];

export type Op =
  | { type: "json-remove"; file: string; path: JsonPath }
  | { type: "json-set"; file: string; path: JsonPath; value: unknown }
  | { type: "json-array-add"; file: string; path: JsonPath; value: string }
  | { type: "json-array-remove"; file: string; path: JsonPath; value: string }
  | { type: "toml-remove-table"; file: string; table: string[] }
  | { type: "toml-append"; file: string; text: string }
  | { type: "remove-dir"; dir: string }
  | { type: "write-files"; files: { path: string; contentBase64: string }[] }
  | { type: "remove-block"; file: string; block: string; occurrence: number };

// ---------------------------------------------------------------------------
// Context items discovered by scanners.
// ---------------------------------------------------------------------------

interface ItemBase {
  /** Stable identity: `${agent}|${kind}|${source}|${name}`. */
  id: string;
  agent: AgentId;
  scope: Scope;
  name: string;
  /** File that defines the item (config file, SKILL.md, or instruction file). */
  source: string;
  /** Tokens injected into the context window at session start. */
  startup: TokenCount;
  /** Whether the item is active. Disabled items are listed but never counted. */
  enabled: boolean;
}

export type McpTransport = "stdio" | "http" | "sse" | "unknown";

export interface McpServerItem extends ItemBase {
  kind: "mcp";
  transport: McpTransport;
  command?: string;
  url?: string;
  estimatedTools: number;
  /** Op that disables the server (undefined when no safe automatic edit exists). */
  disableOp?: Op;
  /** Op that re-enables a server that is present but disabled. */
  enableOp?: Op;
  /** Raw config entry, used by profiles to re-add a removed server. */
  rawEntry: unknown;
  /** Raw TOML text of the server tables (Codex only). */
  rawToml?: string;
  /** Container path of the server map inside the config file (JSON configs only). */
  containerPath?: JsonPath;
}

export interface SkillItem extends ItemBase {
  kind: "skill";
  dir: string;
  description: string;
  /** Tokens of the full SKILL.md body, only loaded when the skill is invoked. */
  onDemand: TokenCount;
  disableOp?: Op;
}

export type LoadMode = "always" | "description" | "on-demand";

export interface InstructionItem extends ItemBase {
  kind: "instruction";
  stats: TextStats;
  loadMode: LoadMode;
  /** Higher rank wins when a duplicate block must be removed from one of two files. */
  rank: number;
  /** The text that counts toward startup context (may be truncated or description-only). */
  loadedText: string;
  importedBy?: string;
  note?: string;
}

export type ContextItem = McpServerItem | SkillItem | InstructionItem;

export function itemCategory(item: ContextItem): Category {
  if (item.kind === "mcp") return "mcp";
  if (item.kind === "skill") return "skills";
  return "instructions";
}

export interface ParseWarning {
  agent: AgentId;
  path: string;
  message: string;
}

export type SessionLogStatus = "found" | "none-found" | "unsupported";

export interface SessionLogInfo {
  status: SessionLogStatus;
  /** Directories that were searched for logs. */
  searched: string[];
  files: number;
  sessions: number;
  windowDays: number;
}

export interface AgentScan {
  agent: AgentId;
  displayName: string;
  /** True when at least one config, instruction, or skill file exists for this agent. */
  detected: boolean;
  items: ContextItem[];
  warnings: ParseWarning[];
  /** Every existing file a scanner read; used by profiles and backups. */
  files: string[];
  sessionLogGlobs: string[];
}

export interface ScanContext {
  cwd: string;
  home: string;
  /** Per-server token overrides supplied by the user (`--mcp-estimate name=tokens`). */
  mcpEstimates: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Analysis results.
// ---------------------------------------------------------------------------

/** `n/a` = always loaded by design (instruction files), so invocation counts do not apply. */
export type UsageStatus = "used" | "unused" | "unknown" | "n/a";

export interface ItemUsage {
  status: UsageStatus;
  invocations: number | null;
  lastUsed?: string;
}

export interface AgentUsage {
  agent: AgentId;
  logs: SessionLogInfo;
  mcp: Record<string, { count: number; lastUsed?: string }>;
  skills: Record<string, { count: number; lastUsed?: string }>;
}

export type DuplicateKind = "same-file" | "cross-scope" | "cross-agent";

export interface DuplicateLocation {
  agent: AgentId;
  itemId: string;
  file: string;
  scope: Scope;
  rank: number;
  /** Character offset of the block in the file (position identity). */
  offset: number;
  /** Index of this occurrence among identical raw blocks in the same file. */
  occurrence: number;
  rawBlock: string;
}

export interface DuplicateGroup {
  kind: DuplicateKind;
  hash: string;
  preview: string;
  tokens: number;
  locations: DuplicateLocation[];
  /** Tokens loaded more than once by a single agent (cross-agent overlap wastes nothing per session). */
  wastedTokens: number;
}

export type Severity = "high" | "medium" | "low" | "info";

export interface TrimAction {
  id: string;
  agent: AgentId;
  category: Category;
  itemId: string;
  label: string;
  reason: string;
  tokens: TokenCount;
  op: Op;
}

export interface Recommendation {
  id: string;
  severity: Severity;
  agent?: AgentId;
  category?: Category;
  title: string;
  detail: string;
  savings?: TokenCount;
  /** Present when `agentdiet trim` can perform the fix automatically and reversibly. */
  action?: TrimAction;
}

export interface AgentReport {
  agent: AgentId;
  displayName: string;
  detected: boolean;
  totals: TokenTotals;
  byCategory: Record<Category, TokenTotals>;
  contextWindow: number;
  percentOfWindow: number;
  items: (ContextItem & { usage: ItemUsage })[];
  logs: SessionLogInfo;
  warnings: ParseWarning[];
}

export interface ScanReport {
  schemaVersion: 1;
  tool: { name: "agentdiet"; version: string };
  generatedAt: string;
  demo: boolean;
  cwd: string;
  home: string;
  contextWindow: number;
  windowDays: number;
  minSessions: number;
  agents: AgentReport[];
  duplicates: DuplicateGroup[];
  recommendations: Recommendation[];
  totals: TokenTotals;
  projected: { totals: TokenTotals; savings: TokenTotals; actions: number };
}

// ---------------------------------------------------------------------------
// Backups and profiles.
// ---------------------------------------------------------------------------

export interface ManifestEntry {
  path: string;
  existed: boolean;
  sha256?: string;
  size?: number;
  mode?: number;
  blob?: string;
  /** For paths that did not exist: deepest ancestor directory that did, so restore can prune dirs it created. */
  existingAncestor?: string;
  /** Hash after the operation ran; used to detect edits made after the trim. `null` = deleted. */
  afterSha256?: string | null;
}

export interface CardSummary {
  agent: AgentId | "all";
  before: { totals: TokenTotals; byCategory: Record<Category, TokenTotals> };
  after: { totals: TokenTotals; byCategory: Record<Category, TokenTotals> };
  trimmed: Record<Category, number>;
  contextWindow: number;
}

export interface BackupManifest {
  version: 1;
  id: string;
  createdAt: string;
  kind: "trim" | "profile" | "restore";
  label: string;
  cwd: string;
  home: string;
  entries: ManifestEntry[];
  actions: { id: string; label: string; category: Category; agent: AgentId; tokens: number; accuracy: TokenAccuracy }[];
  summary?: Partial<Record<AgentId | "all", CardSummary>>;
  /** Set once this backup has been restored; `restore --latest` skips restored backups. */
  restoredAt?: string;
  /** For `restore` backups: the backup that was restored. */
  restoredFrom?: string;
}
