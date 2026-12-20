import { chmodSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isFile, sha256 } from "../fsutil.js";
import type { BackupManifest } from "../types.js";
import { blobPath, createBackup, listBackups, loadBackup, recordAfterState, verifyBackup, writeManifest } from "./backup.js";

export class RestoreError extends Error {
  constructor(
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
    this.name = "RestoreError";
  }
}

export interface RestoreResult {
  manifest: BackupManifest;
  /** Backup of the pre-restore state, so the restore itself can be undone. */
  undo: BackupManifest;
  restored: string[];
  deleted: string[];
  verified: number;
}

/** Removes now-empty directories between `dir` and the ancestor that existed before the operation. */
function pruneEmptyDirs(dir: string, stopAt: string | undefined): void {
  if (!stopAt) return;
  let cur = dir;
  while (cur !== stopAt && cur.startsWith(stopAt + path.sep)) {
    try {
      if (readdirSync(cur).length > 0) return;
      rmdirSync(cur);
    } catch {
      return;
    }
    cur = path.dirname(cur);
  }
}

/** Files changed since the backup's operation ran (restoring would overwrite those changes). */
export function findDrift(manifest: BackupManifest): string[] {
  const drifted: string[] = [];
  for (const e of manifest.entries) {
    if (e.afterSha256 === undefined) continue;
    const current = isFile(e.path) ? sha256(readFileSync(e.path)) : null;
    if (current !== e.afterSha256) drifted.push(e.path);
  }
  return drifted;
}

export function latestRestorable(stateDir: string, filter: { cwd?: string; home?: string } = {}): BackupManifest | undefined {
  return listBackups(stateDir).find(
    (m) =>
      m.kind !== "restore" &&
      !m.restoredAt &&
      (filter.cwd === undefined || m.cwd === filter.cwd) &&
      (filter.home === undefined || m.home === filter.home),
  );
}

export function resolveBackup(stateDir: string, id: string): BackupManifest {
  const exactMatch = loadBackup(stateDir, id);
  if (exactMatch) return exactMatch;
  const matches = listBackups(stateDir).filter((m) => m.id.startsWith(id));
  if (matches.length === 1) return matches[0] as BackupManifest;
  if (matches.length > 1) throw new RestoreError(`backup id "${id}" is ambiguous`, matches.map((m) => m.id));
  throw new RestoreError(`no backup found with id "${id}"`);
}

/**
 * Writes every backed-up file back byte-for-byte and verifies its SHA-256 afterwards.
 * Files that did not exist before the operation are deleted again.
 */
export function restoreBackup(stateDir: string, manifest: BackupManifest, opts: { force?: boolean; now?: Date } = {}): RestoreResult {
  const problems = verifyBackup(stateDir, manifest);
  if (problems.length > 0) throw new RestoreError("backup is corrupted; nothing was restored", problems);
  const drift = findDrift(manifest);
  if (drift.length > 0 && !opts.force) {
    throw new RestoreError("files changed after this backup was taken; re-run with --force to overwrite them", drift);
  }

  const undo = createBackup(stateDir, {
    kind: "restore",
    label: `before restoring ${manifest.id}`,
    cwd: manifest.cwd,
    home: manifest.home,
    paths: manifest.entries.map((e) => e.path),
    ...(opts.now ? { now: opts.now } : {}),
  }).manifest;
  undo.restoredFrom = manifest.id;

  const restored: string[] = [];
  const deleted: string[] = [];
  let verified = 0;
  for (const e of manifest.entries) {
    if (!e.existed) {
      if (isFile(e.path)) {
        rmSync(e.path, { force: true });
        deleted.push(e.path);
        pruneEmptyDirs(path.dirname(e.path), e.existingAncestor);
      }
      continue;
    }
    const data = readFileSync(blobPath(stateDir, manifest, e));
    mkdirSync(path.dirname(e.path), { recursive: true });
    writeFileSync(e.path, data);
    if (e.mode !== undefined) chmodSync(e.path, e.mode);
    const check = sha256(readFileSync(e.path));
    if (check !== e.sha256) throw new RestoreError(`SHA-256 mismatch after writing ${e.path}`, [check, e.sha256 ?? ""]);
    verified++;
    restored.push(e.path);
  }

  recordAfterState(stateDir, undo);
  manifest.restoredAt = (opts.now ?? new Date()).toISOString();
  writeManifest(stateDir, manifest);
  return { manifest, undo, restored, deleted, verified };
}
