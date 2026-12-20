import { symlinkSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findDuplicates, normalizeBlock, planBlockRemovals, splitBlocks } from "../../src/analyzers/duplicates.js";
import { scanAgents } from "../../src/scanners/index.js";
import { makeWorkspace } from "../helpers.js";

const BLOCK = "Always run the full test suite with `npm test` before committing, and never push directly to main.";
const OTHER = "Use conventional commit messages such as feat:, fix:, and chore: for every change you make here.";

describe("block splitting", () => {
  it("splits on blank lines but keeps fenced code together", () => {
    const text = "# Title\n\npara one\nline two\n\n```sh\nnpm test\n\nnpm run build\n```\n\nlast";
    expect(splitBlocks(text)).toEqual(["# Title", "para one\nline two", "```sh\nnpm test\n\nnpm run build\n```", "last"]);
  });

  it("normalizes whitespace", () => {
    expect(normalizeBlock("  a\n  b\t c ")).toBe("a b c");
  });
});

describe("findDuplicates", () => {
  it("classifies cross-scope duplicates within one agent", () => {
    const ws = makeWorkspace({ "~/.claude/CLAUDE.md": `# Me\n\n${BLOCK}\n`, "CLAUDE.md": `# Repo\n\n${BLOCK}\n\n${OTHER}\n` });
    const groups = findDuplicates(scanAgents(ws, ["claude-code"]));
    expect(groups).toHaveLength(1);
    expect(groups[0]?.kind).toBe("cross-scope");
    expect(groups[0]?.wastedTokens).toBe(groups[0]?.tokens);
  });

  it("classifies same-file repeats and ignores tiny blocks", () => {
    const ws = makeWorkspace({ "CLAUDE.md": `## Testing\n\n${BLOCK}\n\n## Testing\n\n${BLOCK.replace(/ /g, "  ")}\n` });
    const groups = findDuplicates(scanAgents(ws, ["claude-code"]));
    expect(groups).toHaveLength(1);
    expect(groups[0]?.kind).toBe("same-file");
  });

  it("classifies cross-agent overlap with zero per-session waste, and ignores one file shared by agents", () => {
    const ws = makeWorkspace({ "CLAUDE.md": `${BLOCK}\n`, "AGENTS.md": `${BLOCK}\n\n${OTHER}\n` });
    const groups = findDuplicates(scanAgents(ws));
    expect(groups).toHaveLength(1);
    expect(groups[0]?.kind).toBe("cross-agent");
    expect(groups[0]?.wastedTokens).toBe(0);
    expect(new Set(groups[0]?.locations.map((l) => l.agent))).toEqual(new Set(["claude-code", "codex", "cursor", "opencode"]));
  });
});

describe("planBlockRemovals", () => {
  it("keeps the higher-ranked copy and removes the project copy", () => {
    const ws = makeWorkspace({ "~/.claude/CLAUDE.md": `${BLOCK}\n`, "CLAUDE.md": `${BLOCK}\n` });
    const scans = scanAgents(ws, ["claude-code"]);
    const removals = planBlockRemovals(findDuplicates(scans), scans);
    expect(removals).toHaveLength(1);
    expect(removals[0]?.op).toMatchObject({ type: "remove-block", file: ws.p("CLAUDE.md"), occurrence: 0 });
  });

  it("refuses to edit a file other agents depend on when they would lose the only copy", () => {
    // Codex loads ~/.codex/AGENTS.md + ./AGENTS.md; Cursor and OpenCode only load ./AGENTS.md.
    const ws = makeWorkspace({ "~/.codex/AGENTS.md": `${BLOCK}\n`, "AGENTS.md": `${BLOCK}\n` });
    const scans = scanAgents(ws);
    const groups = findDuplicates(scans);
    expect(groups[0]?.wastedTokens).toBeGreaterThan(0);
    expect(planBlockRemovals(groups, scans)).toEqual([]);
  });

  it("removes the later occurrence of a same-file repeat", () => {
    const ws = makeWorkspace({ "AGENTS.md": `${BLOCK}\n\n${OTHER}\n\n${BLOCK}\n` });
    const scans = scanAgents(ws);
    const removals = planBlockRemovals(findDuplicates(scans), scans);
    expect(removals).toHaveLength(1);
    expect(removals[0]?.op).toMatchObject({ occurrence: 1 });
    expect(removals[0]?.agents.sort()).toEqual(["codex", "cursor", "opencode"]);
  });
});

describe("symlinks", () => {
  it("treats a CLAUDE.md symlinked to AGENTS.md as one file, not a duplicate", () => {
    const ws = makeWorkspace({ "AGENTS.md": `${BLOCK}\n\n${OTHER}\n` });
    symlinkSync(ws.p("AGENTS.md"), ws.p("CLAUDE.md"));
    expect(findDuplicates(scanAgents(ws))).toEqual([]);
  });

  it("does not double count one file reached through two paths by the same agent", () => {
    const ws = makeWorkspace({ "CLAUDE.md": `${BLOCK}\n` });
    symlinkSync(ws.p("CLAUDE.md"), ws.p("CLAUDE.local.md"));
    const scans = scanAgents(ws, ["claude-code"]);
    expect(scans[0]?.items.filter((i) => i.kind === "instruction")).toHaveLength(1);
    expect(findDuplicates(scans)).toEqual([]);
  });
});
