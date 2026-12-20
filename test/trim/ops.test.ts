import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyOp, OpError, orderOps, validateEditedFiles } from "../../src/trim/ops.js";
import { makeWorkspace } from "../helpers.js";

describe("JSON ops", () => {
  it("removes a key while preserving comments and indentation", () => {
    const ws = makeWorkspace();
    const file = ws.write(".cursor/mcp.json", '{\n    // keep me\n    "mcpServers": {\n        "a": { "command": "x" },\n        "b": { "command": "y" }\n    }\n}\n');
    applyOp({ type: "json-remove", file, path: ["mcpServers", "a"] });
    const out = readFileSync(file, "utf8");
    expect(out).toBe('{\n    // keep me\n    "mcpServers": {\n        "b": { "command": "y" }\n    }\n}\n');
    applyOp({ type: "json-remove", file, path: ["mcpServers", "a"] });
    expect(readFileSync(file, "utf8")).toBe(out);
  });

  it("creates a settings file and appends to arrays idempotently", () => {
    const ws = makeWorkspace();
    const file = ws.p(".claude/settings.local.json");
    applyOp({ type: "json-array-add", file, path: ["disabledMcpjsonServers"], value: "postgres" });
    applyOp({ type: "json-array-add", file, path: ["disabledMcpjsonServers"], value: "sentry" });
    applyOp({ type: "json-array-add", file, path: ["disabledMcpjsonServers"], value: "sentry" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ disabledMcpjsonServers: ["postgres", "sentry"] });
    applyOp({ type: "json-array-remove", file, path: ["disabledMcpjsonServers"], value: "postgres" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ disabledMcpjsonServers: ["sentry"] });
  });

  it("sets nested values", () => {
    const ws = makeWorkspace({ "opencode.json": '{ "mcp": { "n": { "type": "remote" } } }' });
    applyOp({ type: "json-set", file: ws.p("opencode.json"), path: ["mcp", "n", "enabled"], value: false });
    expect(JSON.parse(readFileSync(ws.p("opencode.json"), "utf8")).mcp.n.enabled).toBe(false);
  });
});

describe("TOML ops", () => {
  const TOML = 'model = "o3"\n\n# docs server\n[mcp_servers.context7]\ncommand = "npx"\n\n[mcp_servers.linear]\ncommand = "npx"\n\n[mcp_servers.linear.env]\nK = "v"\n\n[tui]\nx = 1\n';

  it("removes a table, its subtables and its leading comment", () => {
    const ws = makeWorkspace({ "~/.codex/config.toml": TOML });
    const file = ws.p("~/.codex/config.toml");
    applyOp({ type: "toml-remove-table", file, table: ["mcp_servers", "linear"] });
    applyOp({ type: "toml-remove-table", file, table: ["mcp_servers", "context7"] });
    expect(readFileSync(file, "utf8")).toBe('model = "o3"\n\n[tui]\nx = 1\n');
    expect(() => applyOp({ type: "toml-remove-table", file, table: ["mcp_servers", "linear"] })).toThrow(OpError);
  });

  it("appends tables back", () => {
    const ws = makeWorkspace({ "~/.codex/config.toml": 'model = "o3"\n' });
    const file = ws.p("~/.codex/config.toml");
    applyOp({ type: "toml-append", file, text: '[mcp_servers.a]\ncommand = "a"\n' });
    expect(readFileSync(file, "utf8")).toBe('model = "o3"\n\n[mcp_servers.a]\ncommand = "a"\n');
    validateEditedFiles([{ type: "toml-append", file, text: "" }]);
    writeFileSync(file, "[[[broken");
    expect(() => validateEditedFiles([{ type: "toml-append", file, text: "" }])).toThrow(/invalid TOML/);
  });
});

describe("remove-block", () => {
  it("removes the chosen occurrence and tidies blank lines", () => {
    const ws = makeWorkspace({ "AGENTS.md": "# T\n\nAAA\n\nBBB\n\nAAA\n" });
    const file = ws.p("AGENTS.md");
    applyOp({ type: "remove-block", file, block: "AAA", occurrence: 1 });
    expect(readFileSync(file, "utf8")).toBe("# T\n\nAAA\n\nBBB\n");
    applyOp({ type: "remove-block", file, block: "AAA", occurrence: 0 });
    expect(readFileSync(file, "utf8")).toBe("# T\n\nBBB\n");
  });

  it("preserves CRLF line endings and refuses partial-line matches", () => {
    const ws = makeWorkspace({ "CLAUDE.md": "one\r\n\r\ntwo\r\n\r\nthree\r\n" });
    const file = ws.p("CLAUDE.md");
    applyOp({ type: "remove-block", file, block: "two", occurrence: 0 });
    expect(readFileSync(file, "utf8")).toBe("one\r\n\r\nthree\r\n");
    expect(() => applyOp({ type: "remove-block", file, block: "hre", occurrence: 0 })).toThrow(/standalone/);
  });

  it("orders repeated removals in one file from the last occurrence backwards", () => {
    const ops = orderOps([
      { type: "remove-block", file: "f", block: "x", occurrence: 1 },
      { type: "remove-block", file: "f", block: "x", occurrence: 2 },
      { type: "remove-dir", dir: "d" },
    ]);
    expect(ops.map((o) => (o.type === "remove-block" ? o.occurrence : o.type))).toEqual(["remove-dir", 2, 1]);
  });
});
