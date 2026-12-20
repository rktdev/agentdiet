import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDir, isFile, sha256 } from "../fsutil.js";
import type { BackupManifest, ManifestEntry } from "../types.js";

/** agentdiet's own state lives in `$AGENTDIET_HOME`, defaulting to `~/.agentdiet`. */
export function resolveStateDir(home: string = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return env.AGENTDIET_HOME && env.AGENTDIET_HOME.length > 0 ? path.resolve(env.AGENTDIET_HOME) : path.join(home, ".agentdiet");
}

export function backupsDir(stateDir: string): string {
  return path.join(stateDir, "backups");
}

function newId(now: Date): string {
  return `${now.toISOString().replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}`;
}

export interface BackupRequest {
  kind: BackupManifest["kind"];
  label: string;
  cwd: string;
  home: string;
  paths: string[];
  actions?: BackupManifest["actions"];
  now?: Date;
}

/**
 * Copies every path into `<stateDir>/backups/<id>/files/` and records its SHA-256.
 * Paths that do not exist yet are recorded as `existed: false` so restore can delete them.
 * Backups hold copies of agent configs (which may contain API tokens), so they are owner-only.
 */
export function createBackup(stateDir: string, req: BackupRequest): { manifest: BackupManifest; dir: string } {
  const now = req.now ?? new Date();
  const id = newId(now);
  const dir = path.join(backupsDir(stateDir), id);
  const filesDir = path.join(dir, "files");
  mkdirSync(filesDir, { recursive: true, mode: 0o700 });
  const entries: ManifestEntry[] = [];
  const unique = [...new Set(req.paths.map((p) => path.resolve(p)))].sort();
  unique.forEach((p, i) => {
    if (!isFile(p)) {
      let ancestor = path.dirname(p);
      while (!isDir(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
      entries.push({ path: p, existed: false, existingAncestor: ancestor });
      return;
    }
    const data = readFileSync(p);
    const blob = `files/${String(i).padStart(4, "0")}.bin`;
    writeFileSync(path.join(dir, blob), data, { mode: 0o600 });
    entries.push({ path: p, existed: true, sha256: sha256(data), size: data.byteLength, mode: statSync(p).mode & 0o777, blob });
  });
  const manifest: BackupManifest = {
    version: 1,
    id,
    createdAt: now.toISOString(),
    kind: req.kind,
    label: req.label,
    cwd: req.cwd,
    home: req.home,
    entries,
    actions: req.actions ?? [],
  };
  writeManifest(stateDir, manifest);
  return { manifest, dir };
}

export function writeManifest(stateDir: string, manifest: BackupManifest): void {
  const file = path.join(backupsDir(stateDir), manifest.id, "manifest.json");
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
}

/** Records the post-operation hash of every entry so later edits can be detected before a restore. */
export function recordAfterState(stateDir: string, manifest: BackupManifest): BackupManifest {
  for (const e of manifest.entries) e.afterSha256 = isFile(e.path) ? sha256(readFileSync(e.path)) : null;
  writeManifest(stateDir, manifest);
  return manifest;
}

export function listBackups(stateDir: string): BackupManifest[] {
  const dir = backupsDir(stateDir);
  let ids: string[];
  try {
    ids = readdirSync(dir);
  } catch {
    return [];
  }
  const out: BackupManifest[] = [];
  for (const id of ids) {
    const m = loadBackup(stateDir, id);
    if (m) out.push(m);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function loadBackup(stateDir: string, id: string): BackupManifest | undefined {
  try {
    const m = JSON.parse(readFileSync(path.join(backupsDir(stateDir), id, "manifest.json"), "utf8")) as BackupManifest;
    return m.version === 1 && Array.isArray(m.entries) ? m : undefined;
  } catch {
    return undefined;
  }
}

/** Checks every blob against the SHA-256 recorded when it was taken. */
export function verifyBackup(stateDir: string, manifest: BackupManifest): string[] {
  const problems: string[] = [];
  for (const e of manifest.entries) {
    if (!e.existed) continue;
    const blobPath = path.join(backupsDir(stateDir), manifest.id, e.blob ?? "");
    if (!e.blob || !isFile(blobPath)) {
      problems.push(`missing blob for ${e.path}`);
      continue;
    }
    if (sha256(readFileSync(blobPath)) !== e.sha256) problems.push(`checksum mismatch for ${e.path}`);
  }
  return problems;
}

export function blobPath(stateDir: string, manifest: BackupManifest, entry: ManifestEntry): string {
  return path.join(backupsDir(stateDir), manifest.id, entry.blob ?? "");
}
