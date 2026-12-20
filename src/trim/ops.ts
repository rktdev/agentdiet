import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getNodeValue, parse as parseJsonc, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { isDir, isFile, walkFiles } from "../fsutil.js";
import { findTomlTables } from "../scanners/common.js";
import type { JsonPath, Op } from "../types.js";
import { jsonArrayAppend, jsonRemove, jsonSet, jsonValueAt } from "./jsonedit.js";

export class OpError extends Error {
  constructor(
    message: string,
    readonly op: Op,
  ) {
    super(message);
    this.name = "OpError";
  }
}

/** Every file an operation may create, modify or delete. Used to build the backup before anything changes. */
export function opPaths(op: Op): string[] {
  switch (op.type) {
    case "remove-dir":
      return isDir(op.dir) ? walkFiles(op.dir, { maxDepth: 32 }) : [];
    case "write-files":
      return op.files.map((f) => f.path);
    default:
      return [op.file];
  }
}

export function describeOp(op: Op, where: (p: string) => string = (p) => p): string {
  switch (op.type) {
    case "json-remove":
      return `remove ${formatPath(op.path)} from ${where(op.file)}`;
    case "json-set":
      return `set ${formatPath(op.path)} = ${JSON.stringify(op.value)} in ${where(op.file)}`;
    case "json-array-add":
      return `add "${op.value}" to ${formatPath(op.path)} in ${where(op.file)}`;
    case "json-array-remove":
      return `remove "${op.value}" from ${formatPath(op.path)} in ${where(op.file)}`;
    case "toml-remove-table":
      return `remove [${op.table.join(".")}] from ${where(op.file)}`;
    case "toml-append":
      return `append TOML tables to ${where(op.file)}`;
    case "remove-dir":
      return `move ${where(op.dir)} into the backup`;
    case "write-files":
      return `write ${op.files.length} file(s)`;
    case "remove-block":
      return `remove duplicate block from ${where(op.file)}`;
  }
}

function formatPath(p: JsonPath): string {
  return p.map((s) => (typeof s === "number" ? `[${s}]` : /^[A-Za-z_$][\w$]*$/.test(s) ? `.${s}` : `[${JSON.stringify(s)}]`)).join("").replace(/^\./, "");
}

function readOrEmpty(file: string): string {
  return isFile(file) ? readFileSync(file, "utf8") : "";
}

function writeText(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function jsonValue(text: string, p: JsonPath): unknown {
  const node = jsonValueAt(text, p);
  return node ? getNodeValue(node) : undefined;
}

function removeBlock(text: string, block: string, occurrence: number, op: Op): string {
  const crlf = text.includes("\r\n");
  const src = crlf ? text.replace(/\r\n/g, "\n") : text;
  let idx = -1;
  for (let n = 0, from = 0; n <= occurrence; n++) {
    idx = src.indexOf(block, from);
    if (idx < 0) throw new OpError(`duplicate block no longer present (occurrence ${occurrence})`, op);
    from = idx + block.length;
  }
  const end = idx + block.length;
  const startsLine = idx === 0 || src[idx - 1] === "\n";
  const endsLine = end === src.length || src[end] === "\n";
  if (!startsLine || !endsLine) throw new OpError("duplicate block is no longer a standalone paragraph", op);
  let before = src.slice(0, idx);
  let after = src.slice(end);
  if (before.length === 0) after = after.replace(/^\n+/, "");
  else {
    after = after.replace(/^\n{1,2}/, "");
    if (after.length === 0) before = before.replace(/\n+$/, "\n");
  }
  const out = before + after;
  return crlf ? out.replace(/\n/g, "\r\n") : out;
}

function removeTomlTables(text: string, table: string[], op: Op): string {
  const blocks = findTomlTables(text, table);
  if (blocks.length === 0) throw new OpError(`[${table.join(".")}] not found`, op);
  let out = text;
  for (const b of [...blocks].sort((a, c) => c.start - a.start)) out = out.slice(0, b.start) + out.slice(b.end);
  return out.replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
}

/** Applies a single operation to disk. Throws OpError when the file no longer matches expectations. */
export function applyOp(op: Op): void {
  switch (op.type) {
    case "json-remove": {
      const text = readOrEmpty(op.file);
      if (jsonValueAt(text, op.path) === undefined) return;
      writeText(op.file, jsonRemove(text, op.path));
      return;
    }
    case "json-set": {
      writeText(op.file, jsonSet(readOrEmpty(op.file), op.path, op.value));
      return;
    }
    case "json-array-add": {
      const text = readOrEmpty(op.file);
      const current = jsonValue(text, op.path);
      if (current !== undefined && !Array.isArray(current)) throw new OpError(`${formatPath(op.path)} is not an array`, op);
      if (Array.isArray(current) && current.includes(op.value)) return;
      writeText(op.file, jsonArrayAppend(text, op.path, op.value));
      return;
    }
    case "json-array-remove": {
      const text = readOrEmpty(op.file);
      const current = jsonValue(text, op.path);
      if (!Array.isArray(current)) return;
      const idx = current.indexOf(op.value);
      if (idx < 0) return;
      writeText(op.file, jsonRemove(text, [...op.path, idx]));
      return;
    }
    case "toml-remove-table": {
      writeText(op.file, removeTomlTables(readOrEmpty(op.file), op.table, op));
      return;
    }
    case "toml-append": {
      const text = readOrEmpty(op.file).replace(/\s+$/, "");
      writeText(op.file, (text.length > 0 ? `${text}\n\n` : "") + op.text.trim() + "\n");
      return;
    }
    case "remove-dir": {
      rmSync(op.dir, { recursive: true, force: true });
      return;
    }
    case "write-files": {
      for (const f of op.files) {
        mkdirSync(path.dirname(f.path), { recursive: true });
        writeFileSync(f.path, Buffer.from(f.contentBase64, "base64"));
      }
      return;
    }
    case "remove-block": {
      writeText(op.file, removeBlock(readOrEmpty(op.file), op.block, op.occurrence, op));
      return;
    }
  }
}

/** Orders ops so that repeated block removals in one file run from the last occurrence backwards. */
export function orderOps(ops: Op[]): Op[] {
  const blocks = ops.filter((o): o is Extract<Op, { type: "remove-block" }> => o.type === "remove-block");
  const rest = ops.filter((o) => o.type !== "remove-block");
  blocks.sort((a, b) => (a.file === b.file ? b.occurrence - a.occurrence : a.file.localeCompare(b.file)));
  return [...rest, ...blocks];
}

/** Re-parses every edited config file; throws if an edit produced invalid JSON or TOML. */
export function validateEditedFiles(ops: Op[]): void {
  for (const op of ops) {
    if (op.type === "remove-dir" || op.type === "write-files" || op.type === "remove-block") continue;
    if (!isFile(op.file)) continue;
    const text = readFileSync(op.file, "utf8");
    if (op.type.startsWith("toml")) {
      try {
        parseToml(text);
      } catch (err) {
        throw new OpError(`edit produced invalid TOML in ${op.file}: ${(err as Error).message.split("\n")[0]}`, op);
      }
    } else {
      const errors: ParseError[] = [];
      parseJsonc(text, errors, { allowTrailingComma: true });
      if (errors.length > 0) throw new OpError(`edit produced invalid JSON in ${op.file}`, op);
    }
  }
}
