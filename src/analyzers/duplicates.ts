import { readText, realpathSafe, sha256 } from "../fsutil.js";
import { countTokens } from "../tokens.js";
import type { AgentId, AgentScan, DuplicateGroup, DuplicateKind, DuplicateLocation, InstructionItem, Op } from "../types.js";

/** Blocks smaller than this are too generic ("## Testing") to be meaningful duplicates. */
export const MIN_BLOCK_TOKENS = 12;
export const MIN_BLOCK_CHARS = 40;

/** Splits markdown into blank-line separated blocks, keeping fenced code blocks intact. */
export function splitBlocks(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let cur: string[] = [];
  let inFence = false;
  const flush = () => {
    if (cur.length > 0) blocks.push(cur.join("\n"));
    cur = [];
  };
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && line.trim() === "") {
      flush();
      continue;
    }
    cur.push(line);
  }
  flush();
  return blocks;
}

export function normalizeBlock(block: string): string {
  return block.replace(/\s+/g, " ").trim();
}

function countOccurrences(haystack: string, needle: string, before: number): number {
  let n = 0;
  let idx = haystack.indexOf(needle);
  while (idx >= 0 && idx < before) {
    n++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return n;
}

interface Position extends DuplicateLocation {
  key: string;
}

/**
 * Finds instruction blocks that appear in more than one place.
 * - same-file:  repeated inside one file
 * - cross-scope: one agent loads two files that both contain the block (e.g. ~/.claude/CLAUDE.md and ./CLAUDE.md)
 * - cross-agent: different agents' files contain the block (e.g. CLAUDE.md and AGENTS.md); no per-session waste
 */
export function findDuplicates(scans: AgentScan[]): DuplicateGroup[] {
  const byHash = new Map<string, { preview: string; tokens: number; positions: Position[] }>();
  const fileTexts = new Map<string, string>();

  for (const scan of scans) {
    for (const item of scan.items) {
      if (item.kind !== "instruction" || item.loadMode !== "always" || !item.enabled) continue;
      const text = item.loadedText;
      const real = realpathSafe(item.source);
      let fileText = fileTexts.get(real);
      if (fileText === undefined) {
        const r = readText(item.source);
        fileText = r.ok ? r.text.replace(/\r\n/g, "\n") : text;
        fileTexts.set(real, fileText);
      }
      let searchFrom = 0;
      for (const raw of splitBlocks(text)) {
        const norm = normalizeBlock(raw);
        const at = fileText.indexOf(raw, searchFrom);
        if (at >= 0) searchFrom = at + raw.length;
        if (norm.length < MIN_BLOCK_CHARS) continue;
        if (/^#{1,6}\s/.test(norm) && !raw.includes("\n")) continue;
        const tokens = countTokens(raw);
        if (tokens < MIN_BLOCK_TOKENS) continue;
        const hash = sha256(norm).slice(0, 16);
        const group = byHash.get(hash) ?? { preview: norm.slice(0, 80), tokens, positions: [] };
        const occurrence = at >= 0 ? countOccurrences(fileText, raw, at) : 0;
        group.positions.push({
          key: `${real}@${at}`,
          agent: item.agent,
          itemId: item.id,
          file: item.source,
          scope: item.scope,
          rank: item.rank,
          offset: at,
          occurrence,
          rawBlock: raw,
        });
        byHash.set(hash, group);
      }
    }
  }

  const groups: DuplicateGroup[] = [];
  for (const [hash, g] of byHash) {
    const distinctKeys = new Set(g.positions.map((p) => p.key));
    if (distinctKeys.size < 2) continue;
    const perAgent = new Map<AgentId, Position[]>();
    for (const p of g.positions) {
      const list = perAgent.get(p.agent) ?? [];
      if (!list.some((x) => x.key === p.key)) list.push(p);
      perAgent.set(p.agent, list);
    }
    let wasted = 0;
    let kind: DuplicateKind = "cross-agent";
    for (const list of perAgent.values()) {
      if (list.length < 2) continue;
      wasted += (list.length - 1) * g.tokens;
      const files = new Set(list.map((p) => realpathSafe(p.file)));
      if (files.size === 1 && kind === "cross-agent") kind = "same-file";
      if (files.size > 1) kind = "cross-scope";
    }
    groups.push({
      kind,
      hash,
      preview: g.preview,
      tokens: g.tokens,
      locations: g.positions.map(({ key: _key, ...rest }) => rest),
      wastedTokens: wasted,
    });
  }
  return groups.sort((a, b) => b.wastedTokens - a.wastedTokens || b.tokens - a.tokens || a.hash.localeCompare(b.hash));
}

export interface BlockRemoval {
  group: DuplicateGroup;
  location: DuplicateLocation;
  op: Op;
  /** Agents whose startup context shrinks when this block is removed. */
  agents: AgentId[];
}

/**
 * Chooses which redundant copies to delete. For every agent that loads a block more than once,
 * keep the copy in the highest-ranked file (user > project > local/legacy; first occurrence wins ties)
 * and remove the rest — but only when every agent that reads the edited file still sees another copy.
 */
export function planBlockRemovals(groups: DuplicateGroup[], scans: AgentScan[]): BlockRemoval[] {
  const loaders = new Map<string, AgentId[]>();
  for (const scan of scans) {
    for (const item of scan.items) {
      if (item.kind !== "instruction" || item.loadMode !== "always") continue;
      const real = realpathSafe(item.source);
      const list = loaders.get(real) ?? [];
      if (!list.includes(item.agent)) list.push(item.agent);
      loaders.set(real, list);
    }
  }
  const removals: BlockRemoval[] = [];
  for (const group of groups) {
    if (group.wastedTokens === 0) continue;
    const key = (l: DuplicateLocation) => `${realpathSafe(l.file)}@${l.offset}`;
    const positionsByAgent = new Map<AgentId, DuplicateLocation[]>();
    for (const l of group.locations) {
      const list = positionsByAgent.get(l.agent) ?? [];
      if (!list.some((x) => key(x) === key(l))) list.push(l);
      positionsByAgent.set(l.agent, list);
    }
    const removed = new Set<string>();
    for (const [, list] of positionsByAgent) {
      if (list.length < 2) continue;
      const ordered = [...list].sort((a, b) => b.rank - a.rank || (a.file === b.file ? a.offset - b.offset : 0));
      for (const candidate of ordered.slice(1)) {
        const k = key(candidate);
        if (removed.has(k)) continue;
        const affected = loaders.get(realpathSafe(candidate.file)) ?? [candidate.agent];
        const safe = affected.every((agent) =>
          (positionsByAgent.get(agent) ?? []).some((other) => key(other) !== k && !removed.has(key(other))),
        );
        if (!safe) continue;
        removed.add(k);
        removals.push({
          group,
          location: candidate,
          agents: affected,
          op: { type: "remove-block", file: candidate.file, block: candidate.rawBlock, occurrence: candidate.occurrence },
        });
      }
    }
  }
  return removals;
}

export function instructionItems(scans: AgentScan[]): InstructionItem[] {
  return scans.flatMap((s) => s.items.filter((i): i is InstructionItem => i.kind === "instruction"));
}
