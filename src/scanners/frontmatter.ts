export interface Frontmatter {
  data: Record<string, string | boolean | string[]>;
  body: string;
  hasFrontmatter: boolean;
}

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/''/g, "'");
  }
  return t;
}

function scalar(v: string): string | boolean | string[] {
  const t = v.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t.startsWith("[") && t.endsWith("]")) {
    return t
      .slice(1, -1)
      .split(",")
      .map((s) => unquote(s))
      .filter((s) => s.length > 0);
  }
  return unquote(t);
}

/** Minimal YAML-frontmatter reader covering the shapes used by SKILL.md and .mdc rules. */
export function parseFrontmatter(text: string): Frontmatter {
  const normalized = text.replace(/^\uFEFF/, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(normalized);
  if (!match) return { data: {}, body: normalized, hasFrontmatter: false };
  const lines = (match[1] ?? "").split(/\r?\n/);
  const data: Frontmatter["data"] = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1] as string;
    const rest = kv[2] ?? "";
    if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-" || rest === "") {
      const block: string[] = [];
      const items: string[] = [];
      while (i + 1 < lines.length && /^([ \t]+|$)/.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").length > 0) {
        const next = (lines[++i] ?? "").trim();
        if (next.startsWith("- ")) items.push(unquote(next.slice(2)));
        else block.push(next);
      }
      if (items.length > 0 && block.length === 0) data[key] = items;
      else data[key] = rest.startsWith("|") ? block.join("\n") : block.join(" ");
      continue;
    }
    data[key] = scalar(rest);
  }
  return { data, body: normalized.slice(match[0].length), hasFrontmatter: true };
}

export function fmString(fm: Frontmatter, key: string): string | undefined {
  const v = fm.data[key];
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.join(", ");
  return undefined;
}
