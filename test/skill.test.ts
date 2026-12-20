import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../src/scanners/frontmatter.js";

const skillDir = path.resolve(__dirname, "../skills/agentdiet");
const raw = readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
const fm = parseFrontmatter(raw);

describe("skills/agentdiet/SKILL.md", () => {
  it("has valid Agent Skills frontmatter", () => {
    expect(fm.hasFrontmatter).toBe(true);
    expect(fm.data.name).toBe("agentdiet");
    expect(fm.data.name).toBe(path.basename(skillDir));
    const description = fm.data.description;
    expect(typeof description).toBe("string");
    expect((description as string).trim().length).toBeGreaterThan(0);
    expect((description as string).length).toBeLessThan(200);
  });

  it("documents a read-only audit, a confirmed trim and restore --latest", () => {
    expect(fm.body).toMatch(/read-only/i);
    expect(fm.body).toContain("npx agentdiet --json");
    expect(fm.body).toMatch(/dry run/i);
    expect(fm.body).toContain("npx agentdiet trim --apply");
    expect(fm.body).toContain("npx agentdiet restore --latest");
    expect(fm.body).toContain("npx agentdiet --demo");
    expect(fm.body).toMatch(/unknown/);
  });

  it("uses plain punctuation", () => {
    expect(raw).not.toMatch(/[\u2013\u2014]/);
  });
});
