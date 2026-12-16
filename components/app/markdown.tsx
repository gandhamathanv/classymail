import { Fragment, type ReactNode } from "react";

/**
 * Tiny markdown renderer (headings, lists, bold, italic, code, links). It builds React elements
 * only — text is escaped by React, there is no raw HTML — and links are limited to http(s)/mailto.
 */

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|(?<![*\w])\*[^*\n]+\*(?!\w))/g;

function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
}

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const tok = m[0];
    const key = `${keyBase}-${i++}`;
    if (tok.startsWith("**")) {
      out.push(<strong key={key}>{inline(tok.slice(2, -2), key)}</strong>);
    } else if (tok.startsWith("`")) {
      out.push(
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("[")) {
      const close = tok.indexOf("](");
      const label = tok.slice(1, close);
      const href = safeHref(tok.slice(close + 2, -1));
      out.push(
        href ? (
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2 hover:no-underline"
          >
            {label}
          </a>
        ) : (
          <Fragment key={key}>{label}</Fragment>
        ),
      );
    } else {
      out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    }
    last = idx + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block =
  | { type: "h"; level: number; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "p"; text: string };

function parse(markdown: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      blocks.push({ type: "p", text: "" }); // paragraph break marker
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const prev = blocks[blocks.length - 1];
    if (h) blocks.push({ type: "h", level: h[1].length, text: h[2] });
    else if (ul) {
      if (prev?.type === "list" && !prev.ordered) prev.items.push(ul[1]);
      else blocks.push({ type: "list", ordered: false, items: [ul[1]] });
    } else if (ol) {
      if (prev?.type === "list" && prev.ordered) prev.items.push(ol[1]);
      else blocks.push({ type: "list", ordered: true, items: [ol[1]] });
    } else if (prev?.type === "p" && prev.text) prev.text += ` ${line.trim()}`;
    else blocks.push({ type: "p", text: line.trim() });
  }
  return blocks.filter((b) => b.type !== "p" || b.text);
}

const HEADING = [
  "text-lg font-semibold",
  "text-base font-semibold",
  "text-sm font-semibold",
  "text-sm font-medium",
  "text-sm font-medium",
  "text-sm font-medium",
];

export function Markdown({ source }: { source: string }) {
  const blocks = parse(source);
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed">
      {blocks.map((b, i) => {
        const key = `b${i}`;
        if (b.type === "h") {
          const Tag = `h${Math.min(b.level + 1, 6)}` as "h2";
          return (
            <Tag key={key} className={`${HEADING[b.level - 1]} mt-2 first:mt-0`}>
              {inline(b.text, key)}
            </Tag>
          );
        }
        if (b.type === "list") {
          const Tag = b.ordered ? "ol" : "ul";
          return (
            <Tag key={key} className={`ml-5 flex flex-col gap-1 ${b.ordered ? "list-decimal" : "list-disc"}`}>
              {b.items.map((it, j) => (
                <li key={j}>{inline(it, `${key}-${j}`)}</li>
              ))}
            </Tag>
          );
        }
        return <p key={key}>{inline(b.text, key)}</p>;
      })}
    </div>
  );
}
