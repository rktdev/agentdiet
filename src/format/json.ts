import type { Op, ScanReport } from "../types.js";

/** Masks credentials that commonly appear in MCP launch commands and URLs. */
export function redact(s: string): string {
  return s
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(:[^\s/@]*)?@/gi, "$1***@")
    .replace(/((?:token|api[_-]?key|secret|password|passwd|auth)[^=\s:]*[=:]\s*)\S+/gi, "$1***")
    .replace(/(--(?:token|api-key|apikey|secret|password)[ =])\S+/gi, "$1***")
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abp]-[A-Za-z0-9-]{10,})\b/g, "***");
}

function publicOp(op: Op | undefined): unknown {
  if (!op) return undefined;
  if (op.type === "write-files") return { type: op.type, files: op.files.map((f) => f.path) };
  if (op.type === "json-set") return { type: op.type, file: op.file, path: op.path };
  if (op.type === "toml-append") return { type: op.type, file: op.file };
  return op;
}

/**
 * JSON-safe view of a report: drops raw config entries (which may contain secrets),
 * loaded file contents, and redacts credentials in commands and URLs.
 */
export function publicReport(report: ScanReport): unknown {
  return {
    ...report,
    agents: report.agents.map((a) => ({
      ...a,
      items: a.items.map((item) => {
        const { ...rest } = item as unknown as Record<string, unknown>;
        delete rest.rawEntry;
        delete rest.rawToml;
        delete rest.loadedText;
        if (typeof rest.command === "string") rest.command = redact(rest.command);
        if (typeof rest.url === "string") rest.url = redact(rest.url);
        if (rest.disableOp) rest.disableOp = publicOp(rest.disableOp as Op);
        if (rest.enableOp) rest.enableOp = publicOp(rest.enableOp as Op);
        return rest;
      }),
    })),
    recommendations: report.recommendations.map((r) => (r.action ? { ...r, action: { ...r.action, op: publicOp(r.action.op) } } : r)),
  };
}

export function toJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}
