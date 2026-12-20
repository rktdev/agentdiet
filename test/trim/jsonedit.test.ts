import { describe, expect, it } from "vitest";
import { jsonArrayAppend, jsonRemove, jsonSet } from "../../src/trim/jsonedit.js";

const DOC = `{
    // personal servers
    "mcpServers": {
        "a": { "command": "x" },
        "b": { "command": "y" },
        "c": { "command": "z" }
    }
}
`;

describe("minimal-diff JSON editing", () => {
  it("removes first, middle and last members by deleting only their lines", () => {
    expect(jsonRemove(DOC, ["mcpServers", "a"])).toBe(DOC.replace('        "a": { "command": "x" },\n', ""));
    expect(jsonRemove(DOC, ["mcpServers", "b"])).toBe(DOC.replace('        "b": { "command": "y" },\n', ""));
    expect(jsonRemove(DOC, ["mcpServers", "c"])).toBe(DOC.replace(',\n        "c": { "command": "z" }', ""));
    expect(jsonRemove(DOC, ["mcpServers", "zz"])).toBe(DOC);
  });

  it("empties a container when removing its only member", () => {
    expect(jsonRemove('{ "m": { "only": 1 } }', ["m", "only"])).toBe('{ "m": {} }');
  });

  it("handles single-line containers", () => {
    expect(jsonRemove('{"m": {"a": 1, "b": 2, "c": 3}}', ["m", "b"])).toBe('{"m": {"a": 1, "c": 3}}');
    expect(jsonRemove('{"x": ["a", "b"]}', ["x", 0])).toBe('{"x": ["b"]}');
  });

  it("inserts members using the surrounding indentation", () => {
    const out = jsonSet(DOC, ["mcpServers", "d"], { command: "w", args: ["1"] });
    expect(out).toBe(
      DOC.replace(
        '        "c": { "command": "z" }\n',
        '        "c": { "command": "z" },\n        "d": {\n            "command": "w",\n            "args": [\n                "1"\n            ]\n        }\n',
      ),
    );
    expect(jsonRemove(out, ["mcpServers", "d"])).toBe(DOC);
  });

  it("replaces existing values in place and creates missing parents", () => {
    expect(jsonSet('{\n  "mcp": {\n    "n": { "enabled": true }\n  }\n}\n', ["mcp", "n", "enabled"], false)).toBe(
      '{\n  "mcp": {\n    "n": { "enabled": false }\n  }\n}\n',
    );
    expect(JSON.parse(jsonSet("", ["a", "b"], 1))).toEqual({ a: { b: 1 } });
    expect(JSON.parse(jsonSet('{"x": 1}', ["p", "q", "r"], true))).toEqual({ x: 1, p: { q: { r: true } } });
  });

  it("appends to arrays in their existing style", () => {
    expect(jsonArrayAppend('{\n  "d": [\n    "a"\n  ]\n}', ["d"], "b")).toBe('{\n  "d": [\n    "a",\n    "b"\n  ]\n}');
    expect(jsonArrayAppend('{ "d": ["a"] }', ["d"], "b")).toBe('{ "d": ["a", "b"] }');
    expect(jsonArrayAppend('{\n  "d": []\n}', ["d"], "a")).toBe('{\n  "d": [\n    "a"\n  ]\n}');
    expect(JSON.parse(jsonArrayAppend("{}", ["d"], "a"))).toEqual({ d: ["a"] });
  });

  it("preserves CRLF line endings", () => {
    const crlf = DOC.replace(/\n/g, "\r\n");
    const out = jsonSet(crlf, ["mcpServers", "d"], { k: 1 });
    expect(out.includes("\n") && !/[^\r]\n/.test(out)).toBe(true);
  });
});
