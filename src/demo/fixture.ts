import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * A realistic, bundled workspace for `--demo`: one developer using five agents on a project
 * called acme-api. Everything is synthetic and lives in a temp directory; nothing under the
 * real $HOME is read or written in demo mode.
 */
export const DEMO_VERSION = 1;
export const DEMO_LABEL = "[DEMO]";
const MARKER = ".agentdiet-demo.json";

export interface DemoWorkspace {
  root: string;
  cwd: string;
  home: string;
  stateDir: string;
  created: boolean;
}

export function defaultDemoRoot(): string {
  return path.join(os.tmpdir(), "agentdiet-demo");
}

const GLOBAL_RULES = `Keep pull requests small and focused: one logical change per PR, with a description that explains why the change is needed and how it was tested.`;

const TEST_RULE = `Run the full test suite with \`pnpm test\` before every commit, and never push directly to main; open a pull request and wait for CI to pass.`;

const TS_RULES = `Use strict TypeScript everywhere. Prefer explicit return types on exported functions, avoid \`any\`, and model failures with Result types instead of throwing across module boundaries.`;

const GEMINI_RULE = `Explain your plan in three bullet points before editing files, then make the smallest change that solves the problem and summarize what changed.`;

function claudeLine(ts: string, tool: string, input: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: ts,
    sessionId: "demo",
    message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${tool.length}`, name: tool, input }] },
  });
}

function codexLine(ts: string, name: string, args: Record<string, unknown>, callId: string): string {
  return JSON.stringify({
    timestamp: ts,
    type: "response_item",
    payload: { type: "function_call", name, arguments: JSON.stringify(args), call_id: callId },
  });
}

function files(cwd: string, home: string, now: Date): Record<string, string> {
  const day = (n: number, h = 10) => new Date(now.getTime() - n * 86_400_000 - h * 3_600_000).toISOString();
  const projectKey = cwd.replace(/[^A-Za-z0-9]/g, "-");
  const out: Record<string, string> = {};
  const put = (p: string, content: string) => {
    out[p] = content;
  };

  // ---------------------------------------------------------------- Claude Code
  put(
    "~/.claude.json",
    JSON.stringify(
      {
        numStartups: 214,
        theme: "dark",
        mcpServers: {
          github: { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "<redacted>" } },
          playwright: { type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
          filesystem: { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "~/code"] },
          "sequential-thinking": { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-sequential-thinking"] },
        },
        projects: {
          [cwd]: {
            allowedTools: [],
            mcpServers: { sentry: { type: "http", url: "https://mcp.sentry.dev/mcp" } },
            hasTrustDialogAccepted: true,
          },
        },
      },
      null,
      2,
    ) + "\n",
  );
  put("~/.claude/settings.json", JSON.stringify({ permissions: { allow: ["Bash(pnpm test:*)"] }, model: "sonnet" }, null, 2) + "\n");
  put(
    "~/.claude/CLAUDE.md",
    `# Personal preferences

${GLOBAL_RULES}

Write commit messages in the imperative mood and reference the issue number when there is one.

${TEST_RULE}
`,
  );
  const skills: [string, string][] = [
    ["pdf-tools", "Extract text, tables and form fields from PDF files and convert them to Markdown."],
    ["release-notes", "Draft release notes and a changelog entry from merged pull requests since the last tag."],
    ["k8s-debug", "Diagnose failing Kubernetes deployments: pod events, logs, probes and resource limits."],
    ["sql-optimizer", "Review slow Postgres queries, read EXPLAIN ANALYZE output and propose indexes."],
    ["figma-export", "Export Figma frames as optimized SVG and PNG assets with consistent naming."],
    ["changelog", "Maintain CHANGELOG.md in Keep a Changelog format."],
  ];
  for (const [name, description] of skills) {
    put(
      `~/.claude/skills/${name}/SKILL.md`,
      `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n## When to use\n\n${description}\n\n## Steps\n\n1. Inspect the inputs and confirm the goal with the user.\n2. Run the helper scripts in \`scripts/\` and check their output.\n3. Summarize the result and list any follow-ups.\n`,
    );
  }
  put("~/.claude/skills/pdf-tools/scripts/extract.py", "import sys\n\nprint(open(sys.argv[1], 'rb').read()[:100])\n");

  const claudeSessions: string[][] = [
    [claudeLine(day(1), "mcp__github__create_pull_request"), claudeLine(day(1), "Skill", { skill: "release-notes" })],
    [claudeLine(day(2), "mcp__github__list_issues"), claudeLine(day(2), "mcp__postgres__query", { sql: "select 1" })],
    [claudeLine(day(3), "mcp__github__get_pull_request"), claudeLine(day(3), "Read", { file_path: `${home}/.claude/skills/sql-optimizer/SKILL.md` })],
    [claudeLine(day(5), "Bash", { command: "pnpm test" }), claudeLine(day(5), "mcp__postgres__query", { sql: "explain analyze select * from orders" })],
    [claudeLine(day(6), "mcp__github__search_code", { q: "retry" })],
    [claudeLine(day(8), "Edit", { file_path: `${cwd}/src/server.ts` })],
    [claudeLine(day(11), "mcp__github__create_issue"), claudeLine(day(11), "Skill", { skill: "release-notes" })],
    [claudeLine(day(15), "Bash", { command: "pnpm lint" })],
    [claudeLine(day(21), "mcp__postgres__query", { sql: "select count(*) from users" })],
  ];
  claudeSessions.forEach((lines, i) => put(`~/.claude/projects/${projectKey}/session-${String(i + 1).padStart(2, "0")}.jsonl`, lines.join("\n") + "\n"));

  put(
    "CLAUDE.md",
    `# acme-api

REST API for Acme orders, built with Fastify, Postgres and Redis. See @docs/architecture.md for the module layout.

## Commands

- \`pnpm dev\` starts the API on port 3000 with hot reload.
- \`pnpm test\` runs vitest; \`pnpm test:e2e\` needs Docker running.
- \`pnpm db:migrate\` applies migrations from \`migrations/\`.

## Workflow

${TEST_RULE}

${TS_RULES}

## Conventions

Handlers live in \`src/routes/<resource>.ts\` and must validate input with zod schemas from \`src/schemas/\`. Never query the database from a route handler directly; go through the repository layer in \`src/repos/\`.

${TS_RULES}
`,
  );
  put(
    "docs/architecture.md",
    `# Architecture

The API is split into three layers. Routes parse and validate HTTP input, services hold business rules, and repositories own all SQL. Background jobs run in a separate worker process that consumes Redis streams.

- \`src/routes/\`: Fastify route modules, one per resource.
- \`src/services/\`: business logic, pure where possible.
- \`src/repos/\`: Postgres access via Kysely.
- \`src/jobs/\`: stream consumers for email, billing and webhooks.

Errors are mapped to RFC 7807 problem responses in \`src/http/errors.ts\`.
`,
  );
  put(
    ".mcp.json",
    JSON.stringify(
      {
        mcpServers: {
          postgres: { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgresql://localhost/acme"] },
          linear: { type: "http", url: "https://mcp.linear.app/mcp" },
        },
      },
      null,
      2,
    ) + "\n",
  );
  put(
    ".claude/skills/api-scaffold/SKILL.md",
    `---\nname: api-scaffold\ndescription: Scaffold a new REST resource with route, schema, service, repository and tests.\n---\n\n# api-scaffold\n\nCreate the five files for a resource and register the route in src/routes/index.ts.\n`,
  );

  // ---------------------------------------------------------------- Codex CLI
  put(
    "~/.codex/config.toml",
    `model = "gpt-5-codex"
approval_policy = "on-request"

[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]

[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]

[mcp_servers.github.env]
GITHUB_PERSONAL_ACCESS_TOKEN = "<redacted>"

# Issue tracker (added for the Q3 planning sprint)
[mcp_servers.linear]
command = "npx"
args = ["-y", "mcp-remote", "https://mcp.linear.app/sse"]

[mcp_servers.notion]
command = "npx"
args = ["-y", "@notionhq/notion-mcp-server"]

[tui]
notifications = true
`,
  );
  put("~/.codex/AGENTS.md", `# Codex defaults\n\n${GLOBAL_RULES}\n\nPrefer \`rg\` over \`grep\` and keep shell commands non-interactive.\n`);
  put(
    "~/.codex/skills/sql-migrate/SKILL.md",
    `---\nname: sql-migrate\ndescription: Write reversible Postgres migrations with matching down steps.\n---\n\n# sql-migrate\n\nAlways pair each up migration with a tested down migration.\n`,
  );
  const codexSessions: string[][] = [
    [codexLine(day(1), "context7__resolve-library-id", { libraryName: "fastify" }, "c1"), codexLine(day(1), "shell", { command: ["bash", "-lc", "pnpm test"] }, "c2")],
    [codexLine(day(4), "github__get_pull_request", { number: 412 }, "c3")],
    [codexLine(day(7), "context7__get-library-docs", { id: "/fastify/fastify" }, "c4")],
    [codexLine(day(9), "shell", { command: ["bash", "-lc", "rg TODO src"] }, "c5")],
    [codexLine(day(13), "github__list_commits", {}, "c6")],
  ];
  codexSessions.forEach((lines, i) => {
    const d = new Date(now.getTime() - (i + 1) * 3 * 86_400_000);
    const dir = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
    put(`~/.codex/sessions/${dir}/rollout-${i + 1}.jsonl`, lines.join("\n") + "\n");
  });
  put(
    "AGENTS.md",
    `# acme-api agent guide

REST API for Acme orders, built with Fastify, Postgres and Redis.

${TEST_RULE}

Handlers live in \`src/routes/<resource>.ts\` and must validate input with zod schemas from \`src/schemas/\`. Never query the database from a route handler directly; go through the repository layer in \`src/repos/\`.
`,
  );

  // ---------------------------------------------------------------- Cursor
  put(
    "~/.cursor/mcp.json",
    `{
  // Personal servers for every Cursor window
  "mcpServers": {
    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] },
    "figma": { "url": "http://127.0.0.1:3845/mcp" }
  }
}
`,
  );
  put(".cursor/mcp.json", JSON.stringify({ mcpServers: { playwright: { command: "npx", args: ["-y", "@playwright/mcp@latest"] } } }, null, 2) + "\n");
  put(".cursor/rules/typescript.mdc", `---\ndescription: TypeScript conventions\nalwaysApply: true\n---\n\n${TS_RULES}\n\nUse named exports only. Keep files under 300 lines and colocate tests as \`*.test.ts\`.\n`);
  put(".cursor/rules/testing.mdc", `---\ndescription: How to write and run tests for acme-api\nalwaysApply: false\n---\n\nUse vitest with the in-memory Postgres harness from test/harness.ts. Snapshot only stable output.\n`);
  put(".cursor/rules/api-design.mdc", `---\nglobs: src/routes/**/*.ts\nalwaysApply: false\n---\n\nEvery route returns typed problem responses on error.\n`);
  put(".cursorrules", `You are working on acme-api.\n\n${TS_RULES}\n`);

  // ---------------------------------------------------------------- Gemini CLI
  put(
    "~/.gemini/settings.json",
    JSON.stringify(
      {
        theme: "GitHub",
        mcpServers: {
          github: { httpUrl: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer <redacted>" } },
          sqlite: { command: "uvx", args: ["mcp-server-sqlite", "--db-path", "~/data/scratch.db"] },
        },
      },
      null,
      2,
    ) + "\n",
  );
  put("~/.gemini/GEMINI.md", `# Global Gemini memory\n\n${GEMINI_RULE}\n`);
  put("GEMINI.md", `# acme-api\n\nFastify + Postgres API. Run \`pnpm test\` before proposing a commit.\n\n${GEMINI_RULE}\n`);

  // ---------------------------------------------------------------- OpenCode
  put(
    "~/.config/opencode/opencode.json",
    JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        mcp: { context7: { type: "remote", url: "https://mcp.context7.com/mcp" } },
      },
      null,
      2,
    ) + "\n",
  );
  put(
    "opencode.json",
    JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        mcp: {
          sentry: { type: "remote", url: "https://mcp.sentry.dev/mcp" },
          memory: { type: "local", command: ["npx", "-y", "@modelcontextprotocol/server-memory"], enabled: false },
        },
      },
      null,
      2,
    ) + "\n",
  );
  put(".opencode/agent/reviewer.md", "---\ndescription: Reviews diffs for correctness, security and missing tests\nmode: subagent\n---\n\nYou are a strict code reviewer.\n");
  return out;
}

/** Creates (or reuses) the demo workspace. Reuse keeps `trim --apply` → `restore` working across runs. */
export function materializeDemo(opts: { root?: string; reset?: boolean; now?: Date } = {}): DemoWorkspace {
  const root = opts.root ?? defaultDemoRoot();
  const cwd = path.join(root, "acme-api");
  const home = path.join(root, "home");
  const stateDir = path.join(root, "state");
  const now = opts.now ?? new Date();
  const markerPath = path.join(root, MARKER);
  let fresh = true;
  if (!opts.reset && existsSync(markerPath)) {
    try {
      const marker = JSON.parse(readFileSync(markerPath, "utf8")) as { version: number; createdAt: string };
      const ageMs = now.getTime() - new Date(marker.createdAt).getTime();
      fresh = marker.version !== DEMO_VERSION || !(ageMs >= 0 && ageMs < 86_400_000);
    } catch {
      fresh = true;
    }
  }
  if (!fresh) return { root, cwd, home, stateDir, created: false };

  if (existsSync(root) && !existsSync(markerPath)) {
    throw new Error(`${root} exists but is not an agentdiet demo workspace; refusing to overwrite it`);
  }
  rmSync(root, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(files(cwd, home, now))) {
    const full = rel.startsWith("~/") ? path.join(home, rel.slice(2)) : path.join(cwd, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    const m = /session-(\d+)\.jsonl$|rollout-(\d+)\.jsonl$/.exec(full);
    if (m) {
      const idx = Number(m[1] ?? m[2]);
      const t = new Date(now.getTime() - idx * 2 * 86_400_000);
      utimesSync(full, t, t);
    }
  }
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(markerPath, JSON.stringify({ version: DEMO_VERSION, createdAt: now.toISOString() }) + "\n");
  return { root, cwd, home, stateDir, created: true };
}
