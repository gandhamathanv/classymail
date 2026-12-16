import { addDays, format, parse } from "date-fns";

export interface DigestItem {
  company: string | null;
  role: string | null;
  category: string;
  summary: string | null;
  eventAt: string | null;
  deadline: string | null;
  meetingLink: string | null;
}

export interface DigestStats {
  date: string;
  totalEmails: number;
  priorityEmails: number;
  counts: Record<string, number>;
  actionNeeded: DigestItem[];
  upcoming: DigestItem[];
  positives: DigestItem[];
  issues: DigestItem[];
  other: DigestItem[];
}

/** Offset (ms) of `timeZone` from UTC at the given instant. */
function tzOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant / 1000) * 1000;
}

/** UTC instant of local midnight at the start of `ymd` in `timeZone`. */
function zonedMidnight(ymd: string, timeZone: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  let t = wall - tzOffsetMs(wall, timeZone);
  t = wall - tzOffsetMs(t, timeZone); // re-evaluate once to handle DST transitions
  return new Date(t);
}

/** [start, end) UTC bounds of the calendar day `ymd` (YYYY-MM-DD) in `timeZone`. */
export function dayBounds(ymd: string, timeZone: string): { start: Date; end: Date } {
  const next = format(addDays(parse(ymd, "yyyy-MM-dd", new Date(0)), 1), "yyyy-MM-dd");
  return { start: zonedMidnight(ymd, timeZone), end: zonedMidnight(next, timeZone) };
}

/** Today's YYYY-MM-DD in `timeZone`. */
export function todayIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function formatWhen(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
}

const label = (i: DigestItem) => [i.company, i.role].filter(Boolean).join(" - ") || "Unknown sender";

/** Deterministic digest used when there is nothing to summarize or Gemini is unavailable. */
export function fallbackMarkdown(stats: DigestStats, timeZone: string): string {
  if (stats.priorityEmails === 0 && stats.upcoming.length === 0) {
    return `# Inbox digest - ${stats.date}\n\nNo priority emails today (${stats.totalEmails} email${stats.totalEmails === 1 ? "" : "s"} received in total).`;
  }
  const section = (title: string, items: DigestItem[], line: (i: DigestItem) => string) =>
    items.length ? `## ${title}\n${items.map((i) => `- ${line(i)}`).join("\n")}\n` : "";
  const plain = (i: DigestItem) => `**${label(i)}**${i.summary ? `: ${i.summary}` : ""}`;
  return [
    `# Inbox digest - ${stats.date}\n`,
    section("🎯 Action needed", stats.actionNeeded, (i) => `${plain(i)}${i.deadline ? ` (by ${formatWhen(i.deadline, timeZone)})` : ""}`),
    section("📅 Upcoming meetings and events", stats.upcoming, (i) => `**${label(i)}**: ${i.category.replaceAll("_", " ")} on ${formatWhen(i.eventAt, timeZone)}${i.meetingLink ? ` - ${i.meetingLink}` : ""}`),
    section("✅ Good news", stats.positives, plain),
    section("⚠️ Issues and warnings", stats.issues, plain),
    section("📬 Other notable", stats.other, plain),
  ]
    .filter(Boolean)
    .join("\n")
    .trim();
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(raw: string): string {
  return escapeHtml(raw)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" style="color:#2563eb">$2</a>');
}

/** Minimal markdown (headings, bullets, bold, bare links) to inline-styled HTML. All input is escaped first. */
export function markdownToHtml(md: string): string {
  const out: string[] = [];
  let inList = false;
  const closeList = () => {
    if (inList) out.push("</ul>");
    inList = false;
  };
  for (const line of md.split(/\r?\n/)) {
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      const size = h[1].length === 1 ? 20 : 16;
      out.push(`<h${h[1].length} style="font-size:${size}px;margin:18px 0 8px;color:#111827">${inline(h[2])}</h${h[1].length}>`);
    } else if (li) {
      if (!inList) out.push('<ul style="margin:0 0 8px;padding-left:20px">');
      inList = true;
      out.push(`<li style="margin:4px 0">${inline(li[1])}</li>`);
    } else if (line.trim()) {
      closeList();
      out.push(`<p style="margin:8px 0">${inline(line)}</p>`);
    } else {
      closeList();
    }
  }
  closeList();
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;max-width:640px">${out.join("\n")}</div>`;
}
