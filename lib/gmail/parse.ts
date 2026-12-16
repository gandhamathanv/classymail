import type { gmail_v1 } from "googleapis";

export const MAX_BODY_CHARS = 4000;

export interface ParsedFrom {
  name: string | null;
  address: string;
}

/** Case-insensitive header lookup. */
export function getHeader(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string | null {
  const lower = name.toLowerCase();
  const h = headers?.find((x) => x.name?.toLowerCase() === lower);
  return h?.value ?? null;
}

/** Parse `"Name" <addr@x.com>`, `Name <addr@x.com>` or a bare address. */
export function parseFrom(raw: string | null | undefined): ParsedFrom {
  const value = (raw ?? "").trim();
  if (!value) return { name: null, address: "" };
  const m = value.match(/^(.*?)<([^<>]+)>\s*$/);
  if (m) {
    const name = m[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1").trim();
    return { name: name || null, address: m[2].trim().toLowerCase() };
  }
  return { name: null, address: value.replace(/^<|>$/g, "").trim().toLowerCase() };
}

export function decodeBase64Url(data: string | null | undefined): string {
  if (!data) return "";
  return Buffer.from(data, "base64url").toString("utf8");
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"',
  ndash: "-", mdash: "-", hellip: "...",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ent: string) => {
    if (ent[0] === "#") {
      const code = ent[1].toLowerCase() === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return " ";
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[ent.toLowerCase()] ?? whole;
  });
}

/** Collapse all whitespace runs to single spaces and trim. */
export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ");
  return collapseWhitespace(decodeEntities(stripped));
}

function collect(part: gmail_v1.Schema$MessagePart | undefined, mime: string, out: string[]): void {
  if (!part) return;
  if (part.mimeType?.toLowerCase() === mime && part.body?.data && !part.filename) {
    out.push(decodeBase64Url(part.body.data));
  }
  for (const child of part.parts ?? []) collect(child, mime, out);
}

/** Extract trimmed plain text: prefer text/plain parts, fall back to stripped text/html. */
export function extractBody(payload: gmail_v1.Schema$MessagePart | undefined, max = MAX_BODY_CHARS): string {
  const plain: string[] = [];
  collect(payload, "text/plain", plain);
  let text = collapseWhitespace(plain.join(" "));
  if (!text) {
    const html: string[] = [];
    collect(payload, "text/html", html);
    text = htmlToText(html.join(" "));
  }
  return text.slice(0, max);
}
