import { describe, expect, it } from "vitest";
import { scanCursor } from "../../src/scanners/cursor.js";
import type { InstructionItem, McpServerItem } from "../../src/types.js";
import { makeWorkspace, skill } from "../helpers.js";

describe("Cursor scanner", () => {
  it("reads user and project mcp.json (with comments)", () => {
    const ws = makeWorkspace({
      "~/.cursor/mcp.json": '{\n  // personal\n  "mcpServers": { "figma": { "url": "https://mcp.figma.com/mcp" } }\n}',
      ".cursor/mcp.json": JSON.stringify({ mcpServers: { playwright: { command: "npx", args: ["@playwright/mcp"] } } }),
    });
    const mcp = scanCursor(ws).items.filter((i): i is McpServerItem => i.kind === "mcp");
    expect(mcp.map((m) => `${m.scope}:${m.name}:${m.transport}`)).toEqual(["user:figma:http", "project:playwright:stdio"]);
    expect(mcp[1]?.estimatedTools).toBe(21);
  });

  it("applies .mdc load modes: alwaysApply, description-only, on-demand", () => {
    const ws = makeWorkspace({
      ".cursor/rules/always.mdc": "---\nalwaysApply: true\n---\nAlways use pnpm in this repo.\n",
      ".cursor/rules/api.mdc": "---\ndescription: Conventions for REST handlers\nalwaysApply: false\n---\nA very long body. ".repeat(1) + "x ".repeat(500),
      ".cursor/rules/nested/tests.mdc": "---\nglobs: test/**/*.ts\n---\nUse vitest.\n",
      ".cursorrules": "Legacy rules here.\n",
      "AGENTS.md": "Shared agent instructions.\n",
    });
    const instr = scanCursor(ws).items.filter((i): i is InstructionItem => i.kind === "instruction");
    const byName = Object.fromEntries(instr.map((i) => [i.name, i]));
    expect(byName["always.mdc"]?.loadMode).toBe("always");
    expect(byName["always.mdc"]?.loadedText).toBe("Always use pnpm in this repo.\n");
    expect(byName["api.mdc"]?.loadMode).toBe("description");
    expect(byName["api.mdc"]?.startup.tokens).toBeLessThan(10);
    expect(byName["nested/tests.mdc"]?.loadMode).toBe("on-demand");
    expect(byName["nested/tests.mdc"]?.startup.tokens).toBe(0);
    expect(byName[".cursorrules"]?.rank).toBe(1);
    expect(byName["AGENTS.md"]?.loadMode).toBe("always");
  });

  it("finds Cursor skills", () => {
    const ws = makeWorkspace({ ".cursor/skills/lint/SKILL.md": skill("lint", "Fix lint errors") });
    expect(scanCursor(ws).items.filter((i) => i.kind === "skill").map((s) => s.name)).toEqual(["lint"]);
  });
});
