import { describe, expect, it } from "vitest";
import { scanAgents } from "../../src/scanners/index.js";
import { scanOpenCode } from "../../src/scanners/opencode.js";
import type { InstructionItem, McpServerItem } from "../../src/types.js";
import { makeWorkspace, skill } from "../helpers.js";

describe("OpenCode scanner", () => {
  it("reads local/remote MCP servers and uses enabled:false as the disable switch", () => {
    const ws = makeWorkspace({
      "opencode.json": JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        mcp: {
          notion: { type: "remote", url: "https://mcp.notion.com/mcp" },
          memory: { type: "local", command: ["npx", "-y", "@modelcontextprotocol/server-memory"], enabled: false },
        },
        instructions: ["docs/*.md", "missing.md"],
      }),
      "docs/a.md": "Doc A",
      "docs/b.md": "Doc B",
      "docs/c.txt": "not matched",
    });
    const scan = scanOpenCode(ws);
    const mcp = scan.items.filter((i): i is McpServerItem => i.kind === "mcp");
    expect(mcp.map((m) => [m.name, m.enabled, m.transport])).toEqual([
      ["notion", true, "http"],
      ["memory", false, "stdio"],
    ]);
    expect(mcp[0]?.disableOp).toEqual({ type: "json-set", file: ws.p("opencode.json"), path: ["mcp", "notion", "enabled"], value: false });
    expect(mcp[1]?.enableOp).toMatchObject({ value: true });
    expect(mcp[1]?.command).toBe("npx -y @modelcontextprotocol/server-memory");
    const instr = scan.items.filter((i) => i.kind === "instruction").map((i) => i.name);
    expect(instr).toEqual(["a.md", "b.md"]);
  });

  it("scans .opencode/ skills and agent descriptions plus AGENTS.md", () => {
    const ws = makeWorkspace({
      ".opencode/skill/migrate/SKILL.md": skill("migrate", "Write DB migrations"),
      ".opencode/agent/reviewer.md": "---\ndescription: Reviews diffs for bugs\n---\nYou are a reviewer.\n",
      "AGENTS.md": "Shared rules",
      "~/.config/opencode/AGENTS.md": "Global rules",
    });
    const scan = scanOpenCode(ws);
    expect(scan.items.filter((i) => i.kind === "skill").map((i) => i.name)).toEqual(["migrate"]);
    const reviewer = scan.items.find((i) => i.name === "agent/reviewer.md") as InstructionItem;
    expect(reviewer.loadMode).toBe("description");
    expect(reviewer.loadedText).toBe("reviewer: Reviews diffs for bugs");
    expect(scan.items.filter((i) => i.name === "AGENTS.md").map((i) => i.scope)).toEqual(["user", "project"]);
  });
});

describe("scanAgents", () => {
  it("scans every agent and dedupes paths when cwd is $HOME", () => {
    const ws = makeWorkspace({ "~/.claude/skills/x/SKILL.md": skill("x", "X skill") });
    const scans = scanAgents({ cwd: ws.home, home: ws.home, mcpEstimates: {} });
    expect(scans.map((s) => s.agent)).toEqual(["claude-code", "codex", "cursor", "gemini-cli", "opencode"]);
    expect(scans[0]?.items.filter((i) => i.kind === "skill")).toHaveLength(1);
  });
});
