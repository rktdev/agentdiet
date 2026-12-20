---
name: agentdiet
description: Audit coding agent startup context for token bloat, find unused MCP servers, skills and duplicate instructions, and safely trim agent configs with reversible backups.
license: MIT
---

# agentdiet

agentdiet measures how many tokens Claude Code, Codex CLI, Cursor, Gemini CLI and OpenCode load before the first prompt, and trims what the user does not use. It runs locally: it reads config files and session logs, never starts MCP servers and makes no network requests. Requires Node.js 20 or newer.

Use it when the user asks why their context window fills up, what their MCP servers, skills or CLAUDE.md / AGENTS.md files cost, which of them are unused, or how to clean up agent configs without breaking anything.

## 1. Audit first (read-only)

```sh
npx agentdiet          # report for every detected agent
npx agentdiet --json   # same data as JSON, easier to parse
```

The audit is read-only and safe to run at any time. Narrow it with `--agent <id>` (`claude-code`, `codex`, `cursor`, `gemini-cli`, `opencode`) or point it at another project with `--cwd <dir>`.

For each agent the report shows startup tokens split into MCP tool schemas, skills (only name and description load at startup) and always-loaded instruction files, plus the share of a 200k context window.

## 2. Explain the findings

- Numbers marked `~` (`"accuracy": "estimated"` in JSON) are estimates, because MCP tool schemas are never fetched. File-based numbers are measured with a local tokenizer.
- Keep two groups apart when you report:
  - **unused**: 0 calls in the local session logs from the last 30 days, across at least 3 sessions. Only Claude Code and Codex CLI logs are parsed.
  - **unknown**: no session logs found for that agent. This is not zero usage, so never describe these items as unused.
- Duplicate instruction blocks loaded twice by the same agent waste tokens every session. The same text kept in files for different agents is advice only.
- Start with the biggest savings and say which file each change would edit.

## 3. Trim only after the user confirms

Never trim on your own initiative. Show the plan first; `trim` without `--apply` is a dry run and writes nothing:

```sh
npx agentdiet trim
npx agentdiet trim --agent codex --only mcp   # narrow the plan
```

Ask the user which items to disable. Once they confirm, apply with the same filters so the change matches the plan they approved:

```sh
npx agentdiet trim --apply --agent codex --only mcp
```

- `--include <name>` adds an item without usage evidence, such as an `unknown` server the user says they never use.
- Filters work by agent and category only. If the plan still lists an item the user wants to keep, do not apply it; explain why instead.
- Ask the user to close running agents first, since some agents rewrite their own config files.
- Before writing anything, agentdiet copies every affected file to `~/.agentdiet/backups/` with SHA-256 checksums. Tell the user the change can be undone byte-for-byte:

```sh
npx agentdiet restore --latest
```

## 4. Preview without touching anything

`npx agentdiet --demo` runs the full audit on a bundled sample workspace, with output labeled `[DEMO]`. `npx agentdiet trim --demo` shows a sample trim plan. Nothing in the user's setup is read or changed.
