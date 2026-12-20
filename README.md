# agentdiet

Measure and trim the context your coding agents load before you type a single prompt.

`agentdiet` scans the config of **Claude Code, Codex CLI, Cursor, Gemini CLI and OpenCode**, reports how many tokens each agent spends at session start on MCP tool schemas, skills and instruction files, finds MCP servers and skills your session logs show you never use, finds instructions loaded twice, and trims them. Every change is reversible and verified against SHA-256 backups.

- **100% local.** Reads files on disk. Never launches MCP servers, never makes network requests, no telemetry.
- **Honest numbers.** File-based tokens are *measured* with a local tokenizer. MCP tokens are *estimated* and always marked `~`.
- **Dry run by default.** Nothing is written without `--apply`. `agentdiet restore --latest` undoes any change byte-for-byte.

![agentdiet](docs/social-preview.png)

## Quick start

```sh
npx agentdiet                  # audit (same as `agentdiet scan`)
npx agentdiet --demo           # try it on a bundled sample workspace, labeled [DEMO]
npx agentdiet trim             # preview what would be trimmed (dry run)
npx agentdiet trim --apply     # do it (backed up first)
npx agentdiet restore --latest # undo it, verified byte-for-byte
npx agentdiet card             # write agentdiet-card.png (1200x630) for X / GitHub
```

Requires Node.js 20 or newer.

## Use as an Agent Skill

```sh
npx skills add rktdev/agentdiet
```

Or copy `skills/agentdiet/SKILL.md` into `.cursor/skills/agentdiet/` or `.claude/skills/agentdiet/`. The skill audits first and trims only after you confirm.

## Example

![agentdiet terminal demo](docs/terminal-demo.png)

`npx agentdiet scan --demo` (excerpt):

```text
agentdiet 0.1.0 · startup context audit [DEMO]
project  /tmp/agentdiet-demo/acme-api
home     /tmp/agentdiet-demo/home
window   200k tokens · usage from session logs in the last 30 days

AGENT          STARTUP  % OF WINDOW                       MCP  SKILLS   INSTR  SESSION LOGS
Claude Code     60,945   30.5% ██████░░░░░░░░░░░░░░    60.4k~    134     441   9 sessions in last 30d
Codex CLI       42,758   21.4% ████░░░░░░░░░░░░░░░░    42.6k~     14     154   5 sessions in last 30d
Cursor          37,236   18.6% ████░░░░░░░░░░░░░░░░    37.0k~      0     206   no session logs found
Gemini CLI      25,498   12.7% ███░░░░░░░░░░░░░░░░░    25.4k~      0      78   no session logs found
OpenCode         7,937    4.0% █░░░░░░░░░░░░░░░░░░░     7.8k~      0     117   no session logs found
             ~ estimated: MCP tool schemas are never fetched; files are measured exactly (o200k_base)

Claude Code  60,945 tokens at startup (575 exact + 60,370 estimated)
  MCP SERVERS                           SCOPE       TOKENS  USAGE
  github                                user       22,060~  5 calls
  playwright                            user       11,610~  unused (0 in 9 sessions)
  ...
PROJECTED AFTER TRIM
  Claude Code     60,945 →   23,090  −62%    30.5% → 11.5% of window
  Codex CLI       42,758 →   23,374  −45%    21.4% → 11.7% of window
```

`npx agentdiet trim --demo --only mcp --agent codex`:

```text
  #  CATEGORY      AGENT          TOKENS  CHANGE
  1  MCP servers   Codex CLI     11,060~  Disable MCP server "linear" (user, ~/.codex/config.toml)
                                        why: 0 invocations in 5 sessions over 30d
                                        op:  remove [mcp_servers.linear] from ~/.codex/config.toml
  2  MCP servers   Codex CLI      8,310~  Disable MCP server "notion" (user, ~/.codex/config.toml)
                                        why: 0 invocations in 5 sessions over 30d
                                        op:  remove [mcp_servers.notion] from ~/.codex/config.toml
```

## Commands

| Command | What it does |
| --- | --- |
| `agentdiet [scan]` | Audit startup tokens per agent, list items with usage, duplicates and recommendations. |
| `agentdiet trim` | Show the trim plan. Add `--apply` to execute it. |
| `agentdiet restore --latest` | Restore the most recent backup that has not been restored yet. |
| `agentdiet restore <id>` / `--list` | Restore a specific backup (id prefix works) or list backups. |
| `agentdiet profile save <name>` | Snapshot which MCP servers and skills are enabled. |
| `agentdiet profile use <name> [--apply]` | Switch to a profile: re-enables and disables items to match it (dry run without `--apply`). |
| `agentdiet profile list` / `delete <name>` | Manage profiles. |
| `agentdiet card [-o file.png\|file.svg]` | Render a 1200x630 before/after card. |

Common options: `--json`, `--demo`, `--agent <id>` (`claude-code`, `codex`, `cursor`, `gemini-cli`, `opencode`; `all` for `card`), `--only mcp,skills,instructions`, `--include <name>`, `--days 30`, `--min-sessions 3`, `--context-window 200000`, `--mcp-estimate <server>=<tokens>`, `--cwd`, `--home`, `--scale 2` (HiDPI card), `--force` (restore over later edits), `--no-color`. `NO_COLOR` is respected. `agentdiet --help` lists everything.

Exit codes: `0` success, `1` runtime error (for example a refused restore), `2` usage error.

## What is scanned

Both the project (`<cwd>`) and the user level (`$HOME`) are scanned. Missing files are skipped silently; unparseable files produce a warning and are never edited.

| Agent | MCP servers | Instructions | Skills | Session logs |
| --- | --- | --- | --- | --- |
| Claude Code | `~/.claude.json` (user + per-project local), `.mcp.json`, `disabledMcpjsonServers` in `~/.claude/settings.json` and `.claude/settings{,.local}.json` | `~/.claude/CLAUDE.md`, `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, plus `@path` imports | `~/.claude/skills/`, `.claude/skills/` | `~/.claude/projects/**/*.jsonl` |
| Codex CLI | `~/.codex/config.toml`, `.codex/config.toml` | `~/.codex/AGENTS.md` (or `AGENTS.override.md`), `AGENTS.md` | `~/.codex/skills/`, `.agents/skills/` | `~/.codex/sessions/**/*.jsonl` |
| Cursor | `~/.cursor/mcp.json`, `.cursor/mcp.json` | `.cursor/rules/**/*.mdc`, `.cursorrules`, `AGENTS.md` | `~/.cursor/skills/`, `.cursor/skills/` | not parsed |
| Gemini CLI | `~/.gemini/settings.json`, `.gemini/settings.json` (honors `mcp.excluded`) | `~/.gemini/GEMINI.md`, `GEMINI.md` (or `context.fileName`), plus `@path` imports | — | not parsed |
| OpenCode | `~/.config/opencode/opencode.json`, `opencode.json` (honors `enabled: false`) | `~/.config/opencode/AGENTS.md`, `AGENTS.md`, `instructions` entries, `.opencode/agent/*.md` descriptions | `.opencode/skill(s)/`, `~/.config/opencode/skill(s)/` | not parsed |

## How tokens are counted

Every number is tagged `exact` or `estimated` in `--json` output, and totals keep the two apart (`{ exact, estimated, total }`).

**Exact (measured).** Instruction files and skill metadata are tokenized locally with `o200k_base` via [`gpt-tokenizer`](https://github.com/niieani/gpt-tokenizer). Byte and line counts are exact too. Each vendor's model uses its own tokenizer, so counts can differ by a few percent from what an agent reports. agentdiet counts only the text that is actually injected at startup:

- Skills: only `name: description` from the frontmatter is loaded at startup; the `SKILL.md` body is reported separately as on-demand.
- Cursor rules: `alwaysApply: true` rules count in full, rules with only a `description` count the description, and glob-only rules count `0` (loaded on demand).
- Codex CLI: the project `AGENTS.md` is capped at 32 KiB (`project_doc_max_bytes`); the overflow is not counted and is flagged.
- Claude Code and Gemini CLI: `@path/to/file` imports are resolved (up to 5 levels deep) and counted.

**Estimated (MCP).** Tool schemas are only known after a server starts and answers `tools/list`. agentdiet never starts servers, so it estimates:

```text
tokens ≈ 60 + tools × 550
```

`tools` comes from a small catalog of well-known servers (for example `github` 40, `playwright` 21, `filesystem` 14, `context7` 2; see `src/estimate.ts`). Unknown servers assume 10 tools. If you know the real number (for example from Claude Code's `/context`), override it with `--mcp-estimate github=18000`.

Not counted: each agent's own system prompt and built-in tools. agentdiet reports only the overhead you control.

## How "unused" is decided

An MCP server or skill is called **unused** only when all of the following are true:

1. The agent has session logs that agentdiet can parse (Claude Code and Codex CLI).
2. At least `--min-sessions` (default 3) sessions fall inside the `--days` window (default 30).
3. None of those sessions invoked it: `mcp__<server>__*` and `Skill` tool calls, `/skill` commands and reads of `skills/<name>/SKILL.md` for Claude Code; MCP function calls, `mcp_tool_call_begin` events and `SKILL.md` reads in shell calls for Codex CLI.

When no logs exist, the item is reported as **unknown: no session logs found**, never as zero usage, and it is not trimmed automatically. You can still trim it explicitly with `--include <name>`.

## What trimming changes

`trim` uses each agent's native configuration and the smallest possible edit. Comments, key order and formatting elsewhere in the file are preserved.

| Item | Change |
| --- | --- |
| Claude Code user/local MCP server | Remove its entry from `~/.claude.json` |
| Claude Code project MCP server (`.mcp.json`) | Add it to `disabledMcpjsonServers` in `.claude/settings.local.json` (your shared `.mcp.json` is left alone) |
| Codex CLI MCP server | Remove its `[mcp_servers.<name>]` tables (and the comment directly above) from `config.toml` |
| Cursor / Gemini CLI MCP server | Remove its entry from `mcp.json` / `settings.json` |
| OpenCode MCP server | Set `"enabled": false` |
| Skill | Move the skill directory into the backup |
| Duplicate instruction block | Delete the redundant copy, keeping the one in the higher-priority file (user-level, then project, then legacy/local files) |

A duplicate block is only removed if every agent that reads the edited file still sees another copy. For example, a block repeated in `~/.codex/AGENTS.md` and `./AGENTS.md` stays, because Cursor and OpenCode read only `./AGENTS.md`. Identical text kept in files for *different* agents (say `CLAUDE.md` and `AGENTS.md`) wastes nothing per session and is reported as advice, not trimmed.

Close running agents before `--apply`: some agents rewrite their own config files while running.

## Reversibility guarantee

Before any write, every affected file is copied to `~/.agentdiet/backups/<id>/` with a manifest recording its SHA-256, size and mode. Files that did not exist yet are recorded too, so a restore deletes them again.

- After applying, edited configs are re-parsed. If any edit fails, or produces invalid JSON or TOML, all changes are rolled back automatically.
- `restore` checks each backup blob's SHA-256 before writing, writes every file back, then verifies the SHA-256 of what is on disk.
- If a file changed after the trim (you edited it, or the agent did), `restore` stops and lists it. `--force` overwrites anyway.
- A restore is itself backed up, so it can be undone with `agentdiet restore <id>`.
- Backups and profiles are created with owner-only permissions (`0700`/`0600`) because agent configs can contain API tokens.

Set `AGENTDIET_HOME` to keep this state somewhere other than `~/.agentdiet`.

## Profiles

```sh
agentdiet profile save full        # everything currently enabled
agentdiet trim --apply
agentdiet profile save lean
agentdiet profile use full --apply # bring Playwright & co. back for a UI-heavy day
agentdiet profile use lean --apply
```

A profile stores the definitions of its enabled MCP servers and the files of its skills, so it can re-add things that were trimmed. Project-scoped items only apply in the project where the profile was saved.

## The share card

`agentdiet card` writes a 1200x630 PNG (or SVG with `-o card.svg`) for the agent with the heaviest startup context, or `--agent <id|all>`. If you have applied a trim, the card shows the measured before and after from that trim; otherwise it shows the projected result and says so. Fonts (Inter and JetBrains Mono, SIL OFL) are bundled, so the PNG looks the same on every machine. SVG output uses the same fonts if installed and falls back to system fonts otherwise.

## Privacy

agentdiet has no network code. It reads local files, writes only when you pass `--apply`, and stores state in `~/.agentdiet`. `--json` output omits raw config entries and file contents and redacts credentials found in commands and URLs.

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
node dist/cli.js scan --demo
```

Layout: `src/scanners/` (one module per agent), `src/analyzers/` (usage, duplicates, advisor), `src/trim/` (ops, backup, trimmer, restore, profiles), `src/card/`, `src/format/`, `src/demo/`, `src/cli.ts`.

## License

MIT. Bundled fonts are licensed under the SIL Open Font License 1.1 (see `assets/fonts/`).
