import { describe, expect, it } from "vitest";
import { scanGeminiCli } from "../../src/scanners/gemini-cli.js";
import type { McpServerItem } from "../../src/types.js";
import { makeWorkspace } from "../helpers.js";

describe("Gemini CLI scanner", () => {
  it("reads mcpServers from user and project settings and honours mcp.excluded", () => {
    const ws = makeWorkspace({
      "~/.gemini/settings.json": JSON.stringify({ mcpServers: { github: { httpUrl: "https://api.githubcopilot.com/mcp/" } } }),
      ".gemini/settings.json": JSON.stringify({ mcpServers: { sqlite: { command: "uvx", args: ["mcp-server-sqlite"] } }, mcp: { excluded: ["sqlite"] } }),
    });
    const mcp = scanGeminiCli(ws).items.filter((i): i is McpServerItem => i.kind === "mcp");
    expect(mcp.map((m) => [m.name, m.scope, m.enabled, m.transport])).toEqual([
      ["github", "user", true, "http"],
      ["sqlite", "project", false, "stdio"],
    ]);
  });

  it("loads GEMINI.md at both scopes and follows @imports", () => {
    const ws = makeWorkspace({
      "~/.gemini/GEMINI.md": "Be concise.\n",
      "GEMINI.md": "Project memory. @./extra.md\n",
      "extra.md": "Extra context.\n",
    });
    const instr = scanGeminiCli(ws).items.filter((i) => i.kind === "instruction");
    expect(instr.map((i) => `${i.scope}:${i.name}`)).toEqual(["user:GEMINI.md", "project:GEMINI.md", "project:extra.md"]);
  });

  it("respects context.fileName overrides", () => {
    const ws = makeWorkspace({
      ".gemini/settings.json": JSON.stringify({ context: { fileName: ["AGENTS.md", "CONTEXT.md"] } }),
      "AGENTS.md": "agents",
      "CONTEXT.md": "context",
      "GEMINI.md": "ignored",
    });
    const instr = scanGeminiCli(ws).items.filter((i) => i.kind === "instruction");
    expect(instr.map((i) => i.name)).toEqual(["AGENTS.md", "CONTEXT.md"]);
  });
});
