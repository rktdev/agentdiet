import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { walkFiles } from "../fsutil.js";
import { scanAgents } from "../scanners/index.js";
import type { AgentId, BackupManifest, Category, JsonPath, McpServerItem, Op, ScanContext, Scope, SkillItem } from "../types.js";
import { AGENT_NAMES } from "../types.js";
import { runChangeSet } from "./trimmer.js";

/**
 * A profile is a named snapshot of which MCP servers and skills are enabled, including enough
 * of their definitions to bring them back. Applying a profile enables/disables items to match
 * it, going through the same backed-up change set as `trim`.
 */
export interface Profile {
  version: 1;
  name: string;
  createdAt: string;
  cwd: string;
  home: string;
  mcp: ProfileMcp[];
  skills: ProfileSkill[];
}

export interface ProfileMcp {
  key: string;
  agent: AgentId;
  scope: Scope;
  name: string;
  source: string;
  containerPath?: JsonPath;
  rawEntry: unknown;
  rawToml?: string;
}

export interface ProfileSkill {
  key: string;
  agent: AgentId;
  scope: Scope;
  name: string;
  dir: string;
  files: { path: string; contentBase64: string }[];
}

export interface ProfileChange {
  direction: "enable" | "disable";
  agent: AgentId;
  category: Category;
  name: string;
  label: string;
  ops: Op[];
}

export class ProfileError extends Error {
  override name = "ProfileError";
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function profilesDir(stateDir: string): string {
  return path.join(stateDir, "profiles");
}

function profilePath(stateDir: string, name: string): string {
  if (!NAME_RE.test(name)) throw new ProfileError(`invalid profile name "${name}" (use letters, digits, . _ -)`);
  return path.join(profilesDir(stateDir), `${name}.json`);
}

export function mcpKey(item: Pick<McpServerItem, "agent" | "source" | "name" | "containerPath">): string {
  return `${item.agent}|${item.source}|${JSON.stringify(item.containerPath ?? [])}|${item.name}`;
}

export function skillKey(item: Pick<SkillItem, "agent" | "dir">): string {
  return `${item.agent}|${item.dir}`;
}

/** Project/local items only belong to the project the profile was saved in. */
function inScope(scope: Scope, profile: Pick<Profile, "cwd">, ctx: ScanContext): boolean {
  return scope === "user" || profile.cwd === ctx.cwd;
}

export function saveProfile(stateDir: string, name: string, ctx: ScanContext, now = new Date()): Profile {
  const file = profilePath(stateDir, name);
  const scans = scanAgents(ctx);
  const mcp: ProfileMcp[] = [];
  const skills: ProfileSkill[] = [];
  for (const scan of scans) {
    for (const item of scan.items) {
      if (!item.enabled) continue;
      if (item.kind === "mcp") {
        mcp.push({
          key: mcpKey(item),
          agent: item.agent,
          scope: item.scope,
          name: item.name,
          source: item.source,
          rawEntry: item.rawEntry,
          ...(item.containerPath ? { containerPath: item.containerPath } : {}),
          ...(item.rawToml ? { rawToml: item.rawToml } : {}),
        });
      } else if (item.kind === "skill") {
        skills.push({
          key: skillKey(item),
          agent: item.agent,
          scope: item.scope,
          name: item.name,
          dir: item.dir,
          files: walkFiles(item.dir).map((f) => ({ path: f, contentBase64: readFileSync(f).toString("base64") })),
        });
      }
    }
  }
  const profile: Profile = { version: 1, name, createdAt: now.toISOString(), cwd: ctx.cwd, home: ctx.home, mcp, skills };
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(profile, null, 2) + "\n", { mode: 0o600 });
  return profile;
}

export function loadProfile(stateDir: string, name: string): Profile {
  try {
    return JSON.parse(readFileSync(profilePath(stateDir, name), "utf8")) as Profile;
  } catch (err) {
    if (err instanceof ProfileError) throw err;
    throw new ProfileError(`profile "${name}" not found`);
  }
}

export function listProfiles(stateDir: string): Profile[] {
  let names: string[];
  try {
    names = readdirSync(profilesDir(stateDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return names
    .map((f) => {
      try {
        return JSON.parse(readFileSync(path.join(profilesDir(stateDir), f), "utf8")) as Profile;
      } catch {
        return undefined;
      }
    })
    .filter((p): p is Profile => p !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function deleteProfile(stateDir: string, name: string): void {
  loadProfile(stateDir, name);
  rmSync(profilePath(stateDir, name));
}

function addOp(entry: ProfileMcp): Op | undefined {
  if (entry.rawToml) return { type: "toml-append", file: entry.source, text: entry.rawToml };
  if (entry.containerPath) return { type: "json-set", file: entry.source, path: [...entry.containerPath, entry.name], value: entry.rawEntry };
  return undefined;
}

/** Computes the changes needed to make the current configuration match the profile. */
export function planProfile(profile: Profile, ctx: ScanContext): { changes: ProfileChange[]; skipped: string[] } {
  const scans = scanAgents(ctx);
  const changes: ProfileChange[] = [];
  const skipped: string[] = [];
  const wantMcp = new Map(profile.mcp.filter((m) => inScope(m.scope, profile, ctx)).map((m) => [m.key, m]));
  const wantSkills = new Map(profile.skills.filter((s) => inScope(s.scope, profile, ctx)).map((s) => [s.key, s]));
  const currentMcp = new Map<string, McpServerItem>();
  const currentSkills = new Map<string, SkillItem>();

  for (const scan of scans) {
    for (const item of scan.items) {
      if (item.kind === "mcp") currentMcp.set(mcpKey(item), item);
      if (item.kind === "skill") currentSkills.set(skillKey(item), item);
    }
  }
  const tag = (agent: AgentId, what: string) => `${what} (${AGENT_NAMES[agent]})`;

  for (const [key, item] of currentMcp) {
    if (!item.enabled || wantMcp.has(key) || !inScope(item.scope, profile, ctx)) continue;
    if (!item.disableOp) {
      skipped.push(`cannot disable ${tag(item.agent, `MCP server "${item.name}"`)} automatically`);
      continue;
    }
    changes.push({ direction: "disable", agent: item.agent, category: "mcp", name: item.name, label: `disable ${tag(item.agent, `MCP server "${item.name}"`)}`, ops: [item.disableOp] });
  }
  for (const [key, entry] of wantMcp) {
    const current = currentMcp.get(key);
    if (current?.enabled) continue;
    const add = addOp(entry);
    let ops: Op[] | undefined;
    if (current?.enableOp) ops = [current.enableOp];
    else if (current && entry.rawToml && add) ops = [{ type: "toml-remove-table", file: entry.source, table: ["mcp_servers", entry.name] }, add];
    else if (add) ops = [add];
    if (!ops) {
      skipped.push(`cannot re-enable ${tag(entry.agent, `MCP server "${entry.name}"`)} automatically`);
      continue;
    }
    changes.push({ direction: "enable", agent: entry.agent, category: "mcp", name: entry.name, label: `enable ${tag(entry.agent, `MCP server "${entry.name}"`)}`, ops });
  }
  for (const [key, item] of currentSkills) {
    if (wantSkills.has(key) || !inScope(item.scope, profile, ctx) || !item.disableOp) continue;
    changes.push({ direction: "disable", agent: item.agent, category: "skills", name: item.name, label: `stash ${tag(item.agent, `skill "${item.name}"`)}`, ops: [item.disableOp] });
  }
  for (const [key, entry] of wantSkills) {
    if (currentSkills.has(key)) continue;
    changes.push({ direction: "enable", agent: entry.agent, category: "skills", name: entry.name, label: `restore ${tag(entry.agent, `skill "${entry.name}"`)}`, ops: [{ type: "write-files", files: entry.files }] });
  }
  return { changes, skipped };
}

export function applyProfile(stateDir: string, profile: Profile, ctx: ScanContext): { manifest: BackupManifest; changes: ProfileChange[]; skipped: string[] } {
  const { changes, skipped } = planProfile(profile, ctx);
  const manifest = runChangeSet({
    stateDir,
    kind: "profile",
    label: `apply profile "${profile.name}"`,
    cwd: ctx.cwd,
    home: ctx.home,
    ops: changes.flatMap((c) => c.ops),
    actions: changes.map((c) => ({ id: `${c.agent}/${c.category}/${c.name}`, label: c.label, category: c.category, agent: c.agent, tokens: 0, accuracy: "exact" })),
  });
  return { manifest, changes, skipped };
}
