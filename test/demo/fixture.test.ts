import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { materializeDemo } from "../../src/demo/fixture.js";
import { buildReport, reportActions } from "../../src/report.js";
import { makeWorkspace } from "../helpers.js";

describe("demo fixture", () => {
  it("creates a workspace that exercises every agent and category", async () => {
    const root = path.join(makeWorkspace().root, "demo");
    const demo = materializeDemo({ root });
    expect(demo.created).toBe(true);
    const { report } = await buildReport({ cwd: demo.cwd, home: demo.home, demo: true });
    expect(report.demo).toBe(true);
    expect(report.agents.every((a) => a.detected)).toBe(true);
    expect(report.agents.map((a) => a.logs.status)).toEqual(["found", "found", "unsupported", "unsupported", "unsupported"]);
    const actions = reportActions(report);
    expect(new Set(actions.map((a) => a.category))).toEqual(new Set(["mcp", "skills", "instructions"]));
    expect(actions).toHaveLength(17);
    expect(report.agents.flatMap((a) => a.warnings)).toEqual([]);
  });

  it("reuses a fresh workspace, recreates on reset, and refuses foreign directories", () => {
    const root = path.join(makeWorkspace().root, "demo");
    expect(materializeDemo({ root }).created).toBe(true);
    expect(materializeDemo({ root }).created).toBe(false);
    expect(materializeDemo({ root, reset: true }).created).toBe(true);
    const old = new Date(Date.now() + 2 * 86_400_000);
    expect(materializeDemo({ root, now: old }).created).toBe(true);

    const foreign = path.join(makeWorkspace().root, "mine");
    mkdirSync(foreign);
    writeFileSync(path.join(foreign, "keep.txt"), "x");
    expect(() => materializeDemo({ root: foreign })).toThrow(/refusing/);
    expect(existsSync(path.join(foreign, "keep.txt"))).toBe(true);
  });
});
