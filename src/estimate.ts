import { estimated } from "./tokens.js";
import type { TokenCount } from "./types.js";

/**
 * MCP tool schemas are only known after a server is launched and asked for `tools/list`.
 * agentdiet never launches servers or touches the network, so MCP overhead is an estimate:
 *
 *   tokens ≈ SERVER_OVERHEAD + tools × TOKENS_PER_TOOL
 *
 * Tool counts come from a small catalog of well-known servers (default toolsets at the time
 * of writing). Unknown servers assume DEFAULT_TOOLS. Override any server with
 * `--mcp-estimate <name>=<tokens>`.
 */
export const TOKENS_PER_TOOL = 550;
export const SERVER_OVERHEAD = 60;
export const DEFAULT_TOOLS = 10;

export interface KnownServer {
  key: string;
  pattern: RegExp;
  tools: number;
}

export const KNOWN_SERVERS: KnownServer[] = [
  { key: "github", pattern: /github/, tools: 40 },
  { key: "playwright", pattern: /playwright/, tools: 21 },
  { key: "chrome-devtools", pattern: /chrome-devtools/, tools: 26 },
  { key: "puppeteer", pattern: /puppeteer/, tools: 7 },
  { key: "filesystem", pattern: /server-filesystem|(^|[^a-z])filesystem/, tools: 14 },
  { key: "git", pattern: /mcp-server-git|(^|[^a-z])git($|[^a-z])/, tools: 12 },
  { key: "postgres", pattern: /postgres/, tools: 1 },
  { key: "sqlite", pattern: /sqlite/, tools: 6 },
  { key: "memory", pattern: /server-memory|(^|[^a-z])memory/, tools: 9 },
  { key: "fetch", pattern: /server-fetch|(^|[^a-z])fetch/, tools: 1 },
  { key: "brave-search", pattern: /brave/, tools: 2 },
  { key: "sequential-thinking", pattern: /sequential/, tools: 1 },
  { key: "time", pattern: /server-time|(^|[^a-z])time($|[^a-z])/, tools: 2 },
  { key: "slack", pattern: /slack/, tools: 8 },
  { key: "sentry", pattern: /sentry/, tools: 12 },
  { key: "linear", pattern: /linear/, tools: 20 },
  { key: "notion", pattern: /notion/, tools: 15 },
  { key: "context7", pattern: /context7/, tools: 2 },
  { key: "figma", pattern: /figma/, tools: 6 },
  { key: "supabase", pattern: /supabase/, tools: 20 },
  { key: "stripe", pattern: /stripe/, tools: 20 },
  { key: "atlassian", pattern: /atlassian|jira|confluence/, tools: 25 },
  { key: "docker", pattern: /docker/, tools: 12 },
  { key: "kubernetes", pattern: /kubernetes|k8s/, tools: 20 },
];

export interface McpEstimateInput {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
}

export function identifyServer(input: McpEstimateInput): KnownServer | undefined {
  const haystacks = [input.name, [input.command ?? "", ...(input.args ?? [])].join(" "), input.url ?? ""].map((s) =>
    s.toLowerCase(),
  );
  for (const known of KNOWN_SERVERS) {
    if (haystacks.some((h) => h.length > 0 && known.pattern.test(h))) return known;
  }
  return undefined;
}

export function estimateMcp(
  input: McpEstimateInput,
  overrides: Record<string, number> = {},
): { count: TokenCount; tools: number } {
  const override = overrides[input.name];
  if (override !== undefined) {
    return { count: estimated(override, "user override (--mcp-estimate)"), tools: 0 };
  }
  const known = identifyServer(input);
  const tools = known?.tools ?? DEFAULT_TOOLS;
  const tokens = SERVER_OVERHEAD + tools * TOKENS_PER_TOOL;
  const basis = known
    ? `~${tools} tools (catalog: ${known.key}) × ${TOKENS_PER_TOOL} tok + ${SERVER_OVERHEAD}`
    : `unknown server: assumed ${tools} tools × ${TOKENS_PER_TOOL} tok + ${SERVER_OVERHEAD}`;
  return { count: estimated(tokens, basis), tools };
}

export function parseEstimateOverrides(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const raw of values) {
    const idx = raw.lastIndexOf("=");
    const name = raw.slice(0, idx).trim();
    const tokens = Number(raw.slice(idx + 1));
    if (idx <= 0 || !Number.isFinite(tokens) || tokens < 0) {
      throw new Error(`Invalid --mcp-estimate value "${raw}" (expected <server>=<tokens>)`);
    }
    out[name] = Math.round(tokens);
  }
  return out;
}
