/**
 * Query logic for the MCP server. Plain async functions that take a Prisma-like `db`
 * so they can be unit-tested with a mock and the server stays thin.
 * NOTE: must not import lib/db (it validates env eagerly) — the server injects it.
 */
import type { PrismaClient } from "../lib/generated/prisma/client";
import { PRIORITY_CATEGORIES } from "../lib/categories";

export type QueryDb = Pick<PrismaClient, "email" | "application" | "dailySummary">;

export const MAX_LIMIT = 50;
export const BODY_EXCERPT_CHARS = 3000;
const UPCOMING_CATEGORIES = ["meeting", "action_needed"];

export type SearchInput = {
  query?: string;
  category?: string;
  tag?: string;
  sentiment?: string;
  from?: string;
  since?: Date;
  until?: Date;
  limit?: number;
};

/** Mirrors lib/tags.normalizeTag (duplicated to keep this module free of the db import). */
function normalizeTag(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_\-:.]/g, "").slice(0, 48);
}

function clampLimit(limit: number | undefined, def: number): number {
  const n = Number.isFinite(limit) ? Math.floor(limit as number) : def;
  return Math.min(Math.max(n, 1), MAX_LIMIT);
}

export function formatInTz(date: Date | null | undefined, timeZone: string): string | null {
  if (!date) return null;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(date);
}

/** YYYY-MM-DD for `now` in the given timezone. */
export function todayInTz(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function buildSearchWhere(input: SearchInput) {
  const and: Record<string, unknown>[] = [];
  const q = input.query?.trim();
  if (q) {
    and.push({
      OR: [
        { subject: { contains: q } },
        { snippet: { contains: q } },
        { company: { contains: q } },
        { role: { contains: q } },
      ],
    });
  }
  if (input.category) and.push({ category: input.category });
  if (input.sentiment) and.push({ sentiment: input.sentiment });
  if (input.tag) and.push({ tags: { some: { tag: { name: normalizeTag(input.tag) } } } });
  if (input.from) {
    and.push({ OR: [{ fromAddress: { contains: input.from } }, { fromName: { contains: input.from } }] });
  }
  if (input.since || input.until) {
    and.push({ receivedAt: { ...(input.since && { gte: input.since }), ...(input.until && { lte: input.until }) } });
  }
  return and.length ? { AND: and } : {};
}

export async function searchEmails(db: QueryDb, input: SearchInput) {
  const rows = await db.email.findMany({
    where: buildSearchWhere(input),
    orderBy: { receivedAt: "desc" },
    take: clampLimit(input.limit, 20),
    include: { tags: { include: { tag: true } } },
  });
  return rows.map((e) => ({
    id: e.id,
    receivedAt: iso(e.receivedAt),
    from: e.fromName ? `${e.fromName} <${e.fromAddress}>` : e.fromAddress,
    subject: e.subject,
    category: e.category,
    company: e.company,
    role: e.role,
    sentiment: e.sentiment,
    eventAt: iso(e.eventAt),
    tags: e.tags.map((t) => t.tag.name),
    aiSummary: e.aiSummary,
  }));
}

export async function getEmail(db: QueryDb, id: string) {
  const e = await db.email.findUnique({
    where: { id },
    include: { tags: { include: { tag: true } }, application: true },
  });
  if (!e) return null;
  const body = e.bodyText ?? "";
  return {
    id: e.id,
    threadId: e.threadId,
    receivedAt: iso(e.receivedAt),
    from: e.fromName ? `${e.fromName} <${e.fromAddress}>` : e.fromAddress,
    subject: e.subject,
    snippet: e.snippet,
    bodyText: body.slice(0, BODY_EXCERPT_CHARS),
    bodyTruncated: body.length > BODY_EXCERPT_CHARS,
    status: e.status,
    category: e.category,
    company: e.company,
    role: e.role,
    sentiment: e.sentiment,
    eventAt: iso(e.eventAt),
    deadline: iso(e.deadline),
    meetingLink: e.meetingLink,
    aiSummary: e.aiSummary,
    confidence: e.confidence,
    classifiedBy: e.classifiedBy,
    tags: e.tags.map((t) => t.tag.name),
    application: e.application
      ? { id: e.application.id, company: e.application.company, role: e.application.role, stage: e.application.stage }
      : null,
  };
}

export async function listCards(
  db: QueryDb,
  input: { stage?: string; company?: string; limit?: number },
) {
  const rows = await db.application.findMany({
    where: {
      ...(input.stage && { stage: input.stage }),
      ...(input.company && { company: { contains: input.company } }),
    },
    orderBy: { lastUpdateAt: "desc" },
    take: clampLimit(input.limit, 20),
    include: { emails: { orderBy: { receivedAt: "desc" }, take: 1, select: { subject: true, receivedAt: true } } },
  });
  return rows.map((a) => ({
    id: a.id,
    company: a.company,
    role: a.role,
    stage: a.stage,
    lastUpdateAt: iso(a.lastUpdateAt),
    nextEventAt: iso(a.nextEventAt),
    latestEmailSubject: a.emails[0]?.subject ?? null,
  }));
}

export async function upcomingEvents(
  db: QueryDb,
  input: { days?: number },
  timeZone: string,
  now = new Date(),
) {
  const days = input.days ?? 7;
  const end = new Date(now.getTime() + days * 86_400_000);
  const rows = await db.email.findMany({
    where: { category: { in: UPCOMING_CATEGORIES }, eventAt: { gte: now, lte: end } },
    orderBy: { eventAt: "asc" },
    take: 100,
  });
  return rows.map((e) => ({
    id: e.id,
    category: e.category,
    company: e.company,
    role: e.role,
    subject: e.subject,
    eventAt: iso(e.eventAt),
    eventAtLocal: formatInTz(e.eventAt, timeZone),
    meetingLink: e.meetingLink,
    aiSummary: e.aiSummary,
  }));
}

function parseStats(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Returns the stored summary; generates only when missing or `regenerate` is set. */
export async function getDailySummary(
  db: QueryDb,
  input: { date?: string; regenerate?: boolean },
  timeZone: string,
  generate: (date: string) => Promise<{ date: string; markdown: string; stats: string }>,
  now = new Date(),
) {
  const date = input.date ?? todayInTz(timeZone, now);
  let row: { date: string; markdown: string; stats: string } | null = null;
  if (!input.regenerate) row = await db.dailySummary.findUnique({ where: { date } });
  const generated = !row;
  if (!row) row = await generate(date);
  return { date: row.date, markdown: row.markdown, stats: parseStats(row.stats), generated };
}

export async function inboxStats(db: QueryDb, input: { days?: number }, now = new Date()) {
  const days = input.days ?? 30;
  const since = new Date(now.getTime() - days * 86_400_000);
  const [byCat, byStage] = await Promise.all([
    db.email.groupBy({ by: ["category"], where: { receivedAt: { gte: since } }, _count: { _all: true } }),
    db.application.groupBy({ by: ["stage"], where: { lastUpdateAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const categories: Record<string, number> = {};
  for (const r of byCat) categories[r.category ?? "unclassified"] = r._count._all;
  const stages: Record<string, number> = {};
  for (const r of byStage) stages[r.stage] = r._count._all;

  const totalEmails = Object.values(categories).reduce((a, b) => a + b, 0);
  const priority = PRIORITY_CATEGORIES.reduce((n, c) => n + (categories[c] ?? 0), 0);
  return {
    days,
    since: since.toISOString(),
    categories,
    stages,
    totalEmails,
    totalCards: Object.values(stages).reduce((a, b) => a + b, 0),
    priority,
    spam: categories.spam ?? 0,
    /** priority / totalEmails; null when there are no emails. */
    priorityRate: totalEmails ? Math.round((priority / totalEmails) * 1000) / 1000 : null,
  };
}
