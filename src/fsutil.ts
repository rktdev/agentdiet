import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Canonical path used to recognise one file reached through different (symlinked) paths. */
export function realpathSafe(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export type ReadResult = { ok: true; text: string } | { ok: false; missing: boolean; error: string };

export function readText(p: string): ReadResult {
  if (!existsSync(p)) return { ok: false, missing: true, error: "not found" };
  try {
    return { ok: true, text: readFileSync(p, "utf8") };
  } catch (err) {
    return { ok: false, missing: false, error: (err as Error).message };
  }
}

/** Sorted child directory names (symlinks to directories included). */
export function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() || (d.isSymbolicLink() && isDir(path.join(dir, d.name))))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

export function listFiles(dir: string, filter: (name: string) => boolean = () => true): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => (d.isFile() || d.isSymbolicLink()) && filter(d.name) && isFile(path.join(dir, d.name)))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** Recursively lists files under `dir` (absolute paths, sorted). Skips node_modules and .git. */
export function walkFiles(dir: string, opts: { maxDepth?: number; filter?: (p: string) => boolean } = {}): string[] {
  const out: string[] = [];
  const maxDepth = opts.maxDepth ?? 12;
  const visit = (d: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) visit(full, depth + 1);
      else if (e.isFile() && (!opts.filter || opts.filter(full))) out.push(full);
    }
  };
  visit(dir, 0);
  return out.sort();
}

export function expandHome(p: string, home: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/")) return path.join(home, p.slice(2));
  return p;
}

/** Display a path relative to cwd or home for compact output. */
export function displayPath(p: string, cwd: string, home: string): string {
  if (p === cwd) return ".";
  if (p.startsWith(cwd + path.sep)) return "./" + path.relative(cwd, p);
  if (p === home) return "~";
  if (p.startsWith(home + path.sep)) return "~/" + path.relative(home, p);
  return p;
}
