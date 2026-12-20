import { applyEdits, findNodeAtLocation, modify, parseTree, type Node } from "jsonc-parser";
import type { JsonPath } from "../types.js";

/**
 * Minimal-diff JSON/JSONC edits: only the lines being added or removed change, so comments,
 * key order and the surrounding formatting of hand-written config files survive untouched.
 */

function detectIndentUnit(text: string): string {
  const m = /^([ \t]+)\S/m.exec(text);
  if (!m) return "  ";
  return (m[1] as string).includes("\t") ? "\t" : (m[1] as string);
}

function eolOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

function lineIndent(text: string, offset: number): string {
  const start = lineStart(text, offset);
  return /^[ \t]*/.exec(text.slice(start, offset + 1))?.[0] ?? "";
}

function startsOwnLine(text: string, offset: number): boolean {
  return text.slice(lineStart(text, offset), offset).trim() === "";
}

function stringifyAt(value: unknown, baseIndent: string, unit: string, eol: string): string {
  return JSON.stringify(value, null, unit).replace(/\n/g, eol + baseIndent);
}

function end(node: Node): number {
  return node.offset + node.length;
}

/** The node that represents a member of its container: the property node for objects, the value for arrays. */
function memberOf(node: Node): Node {
  return node.parent?.type === "property" ? node.parent : node;
}

function isMultiline(text: string, container: Node): boolean {
  const first = container.children?.[0];
  return first ? text.slice(container.offset, first.offset).includes("\n") : false;
}

function removeMember(text: string, member: Node): string {
  const container = member.parent;
  const siblings = container?.children ?? [];
  const idx = siblings.indexOf(member);
  if (!container || idx < 0) return text;
  if (siblings.length === 1) {
    return text.slice(0, container.offset + 1) + text.slice(end(container) - 1);
  }
  const next = siblings[idx + 1];
  if (next) {
    if (startsOwnLine(text, member.offset) && startsOwnLine(text, next.offset)) {
      return text.slice(0, lineStart(text, member.offset)) + text.slice(lineStart(text, next.offset));
    }
    return text.slice(0, member.offset) + text.slice(next.offset);
  }
  const prev = siblings[idx - 1] as Node;
  return text.slice(0, end(prev)) + text.slice(end(member));
}

function insertMember(text: string, container: Node, memberText: (indent: string) => string, unit: string, eol: string): string {
  const children = container.children ?? [];
  const last = children[children.length - 1];
  if (!last) {
    const outer = lineIndent(text, container.offset);
    const inner = outer + unit;
    return text.slice(0, container.offset + 1) + eol + inner + memberText(inner) + eol + outer + text.slice(end(container) - 1);
  }
  if (isMultiline(text, container)) {
    const indent = lineIndent(text, last.offset);
    return text.slice(0, end(last)) + "," + eol + indent + memberText(indent) + text.slice(end(last));
  }
  return text.slice(0, end(last)) + ", " + memberText("") + text.slice(end(last));
}

function fallback(text: string, path: JsonPath, value: unknown, isArrayInsertion = false): string {
  const unit = detectIndentUnit(text);
  const edits = modify(text, path, value, {
    formattingOptions: { insertSpaces: unit !== "\t", tabSize: unit === "\t" ? 1 : unit.length, eol: eolOf(text) },
    isArrayInsertion,
  });
  return applyEdits(text, edits);
}

function rootText(text: string): string {
  return text.trim().length === 0 ? "{}\n" : text;
}

export function jsonValueAt(text: string, path: JsonPath): Node | undefined {
  const tree = parseTree(text);
  return tree ? findNodeAtLocation(tree, path) : undefined;
}

/** Removes the value at `path`. Returns the text unchanged when the path does not exist. */
export function jsonRemove(text: string, path: JsonPath): string {
  const node = jsonValueAt(text, path);
  if (!node) return text;
  return removeMember(text, memberOf(node));
}

export function jsonSet(input: string, path: JsonPath, value: unknown): string {
  const text = rootText(input);
  const unit = detectIndentUnit(text);
  const eol = eolOf(text);
  const existing = jsonValueAt(text, path);
  if (existing) {
    const indent = lineIndent(text, existing.offset);
    return text.slice(0, existing.offset) + stringifyAt(value, indent, unit, eol) + text.slice(end(existing));
  }
  const parent = path.length === 0 ? undefined : jsonValueAt(text, path.slice(0, -1));
  const key = path[path.length - 1];
  if (parent?.type === "object" && typeof key === "string") {
    return insertMember(text, parent, (indent) => `${JSON.stringify(key)}: ${stringifyAt(value, indent, unit, eol)}`, unit, eol);
  }
  return fallback(text, path, value);
}

export function jsonArrayAppend(input: string, path: JsonPath, value: unknown): string {
  const text = rootText(input);
  const node = jsonValueAt(text, path);
  if (!node) return jsonSet(text, path, [value]);
  if (node.type !== "array") throw new Error("target is not an array");
  const unit = detectIndentUnit(text);
  const eol = eolOf(text);
  return insertMember(text, node, (indent) => stringifyAt(value, indent, unit, eol), unit, eol);
}
