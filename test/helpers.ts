import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import type { ScanContext } from "../src/types.js";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

export interface Workspace extends ScanContext {
  root: string;
  stateDir: string;
  /** Resolve a fixture path: `~/x` is under home, anything else under cwd. */
  p(rel: string): string;
  write(rel: string, content: string): string;
}

export function makeWorkspace(files: Record<string, string> = {}): Workspace {
  const root = mkdtempSync(path.join(os.tmpdir(), "agentdiet-test-"));
  roots.push(root);
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const p = (rel: string) => (rel.startsWith("~/") ? path.join(home, rel.slice(2)) : path.join(cwd, rel));
  const write = (rel: string, content: string) => {
    const full = p(rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    return full;
  };
  for (const [rel, content] of Object.entries(files)) write(rel, content);
  return { root, home, cwd, stateDir: path.join(root, "state"), mcpEstimates: {}, p, write };
}

export function skill(name: string, description: string, body = "Steps:\n1. Do the thing.\n"): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}`;
}
