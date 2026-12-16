import { db } from "./db";
import { CATEGORIES, PRIORITY_CATEGORIES, STAGES, type Category, type Stage } from "./categories";
import { addDays, appTimezone, dayKey } from "./format";

export interface SyncStatus {
  counts: { classified: number; pending: number; failed: number; skipped: number; total: number };
  /** Classified emails whose category is a priority category. */
  priority: number;
  lastSyncedAt: string | null;
  syncing: boolean;
  nextSyncAt: string | null;
  gemini: { used: number; limit: number; model: string };
  connected: boolean;
  /** ISO instant the snapshot was taken; lets the client render relative times deterministically. */
  generatedAt: string;
  timezone: string;
}

const DEFAULT_SYNC_CRON = "*/15 * * * *";
const DEFAULT_DIGEST_CRON = "0 20 * * *";
const DEFAULT_DAILY_LIMIT = 900;
const DEFAULT_MODEL = "gemma-4-31b-it";
const MINUTE_MS = 60_000;

const posInt = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/** Local hour (0-23) and minute of an instant in the given timezone. */
function localHourMinute(at: Date, tz: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { hour: get("hour"), minute: get("minute") };
}

/**
 * Next run strictly after `now` for the cron forms we use: every-N-minutes (star-slash-N in the minute field),
 * a fixed minute-of-hour (`M * * * *`) and a daily time (`M H * * *`). node-cron's own getNextRun() only works
 * on a started task, and starting a timer in the web process just to read it is not worth it. Anything else yields null.
 */
export function nextCronRun(expr: string, now: Date, tz: string): Date | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5 || parts.slice(2).some((p) => p !== "*")) return null;
  const [minuteField, hourField] = parts;
  const step = /^\*\/(\d{1,2})$/.exec(minuteField);
  const fixed = /^(\d{1,2})$/.exec(minuteField);
  const hourFixed = /^(\d{1,2})$/.exec(hourField);
  if (hourField !== "*" && !hourFixed) return null;
  const { hour, minute: current } = localHourMinute(now, tz);
  if (!Number.isInteger(current) || !Number.isInteger(hour)) return null;

  let delta: number; // minutes until the next run
  if (hourFixed) {
    const h = Number(hourFixed[1]);
    if (!fixed || h > 23 || Number(fixed[1]) > 59) return null;
    const target = h * 60 + Number(fixed[1]);
    delta = (target - (hour * 60 + current) + 24 * 60) % (24 * 60) || 24 * 60;
  } else if (step) {
    const n = Number(step[1]);
    if (n < 1 || n > 59) return null;
    const next = (Math.floor(current / n) + 1) * n;
    delta = next < 60 ? next - current : 60 - current;
  } else if (fixed) {
    const m = Number(fixed[1]);
    if (m > 59) return null;
    delta = m > current ? m - current : 60 - current + m;
  } else {
    return null;
  }
  return new Date(Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS + delta * MINUTE_MS);
}

export async function getSyncStatus(now: Date = new Date()): Promise<SyncStatus> {
  const timezone = appTimezone();
  const gemini = {
    used: 0,
    limit: posInt(process.env.GEMINI_DAILY_LIMIT, DEFAULT_DAILY_LIMIT),
    model: process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL,
  };
  const status: SyncStatus = {
    counts: { classified: 0, pending: 0, failed: 0, skipped: 0, total: 0 },
    priority: 0,
    lastSyncedAt: null,
    syncing: false,
    nextSyncAt: null,
    gemini,
    connected: false,
    generatedAt: now.toISOString(),
    timezone,
  };

  try {
    nextSyncAtInto(status, now, timezone);
    const [groups, priority, account, lock, usage] = await Promise.all([
      db.email.groupBy({ by: ["status"], _count: true }),
      db.email.count({ where: { status: "classified", category: { in: PRIORITY_CATEGORIES } } }),
      db.account.findFirst({ orderBy: { createdAt: "asc" }, select: { lastSyncedAt: true } }),
      db.jobLock.findUnique({ where: { name: "sync" } }),
      db.geminiUsage.findUnique({ where: { date: dayKey(now, timezone) } }),
    ]);

    const byStatus = new Map<string, number>(groups.map((g) => [g.status, g._count]));
    const c = status.counts;
    c.classified = byStatus.get("classified") ?? 0;
    c.pending = byStatus.get("pending") ?? 0;
    c.failed = byStatus.get("failed") ?? 0;
    c.skipped = byStatus.get("skipped") ?? 0;
    c.total = groups.reduce((sum, g) => sum + g._count, 0);
    status.priority = priority;
    status.connected = account !== null;
    status.lastSyncedAt = account?.lastSyncedAt?.toISOString() ?? null;
    status.syncing = !!lock && lock.expiresAt.getTime() > now.getTime();
    gemini.used = usage?.count ?? 0;
  } catch (e) {
    console.warn("[status] unavailable:", e instanceof Error ? e.message.split("\n")[0] : e);
  }
  return status;
}

function nextSyncAtInto(status: SyncStatus, now: Date, tz: string): void {
  status.nextSyncAt = safeNextRun(syncCron(), now, tz);
}

const syncCron = () => process.env.SYNC_CRON?.trim() || DEFAULT_SYNC_CRON;
const digestCron = () => process.env.DIGEST_CRON?.trim() || DEFAULT_DIGEST_CRON;

function safeNextRun(expr: string, now: Date, tz: string): string | null {
  try {
    return nextCronRun(expr, now, tz)?.toISOString() ?? null;
  } catch {
    return null;
  }
}

/** Human wording for the cron forms nextCronRun understands; the raw expression otherwise. */
export function describeCron(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length === 5 && parts.slice(2).every((p) => p === "*")) {
    const [m, h] = parts;
    const step = /^\*\/(\d{1,2})$/.exec(m);
    if (h === "*" && step) return Number(step[1]) === 1 ? "every minute" : `every ${Number(step[1])} minutes`;
    if (h === "*" && /^\d{1,2}$/.test(m)) return `hourly at :${m.padStart(2, "0")}`;
    if (/^\d{1,2}$/.test(m) && /^\d{1,2}$/.test(h)) return `daily at ${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
  }
  return expr;
}

// ---- Status page ----

const DAY_MS = 24 * 60 * 60 * 1000;
const RUN_HISTORY = 25;
const MAX_FAILED_LISTED = 50;
/** Upper bound on rows aggregated in memory for the 24h figures. */
const MAX_AGG_ROWS = 5000;

export type RunStatus = "running" | "success" | "error" | "locked";

export interface SyncRunView {
  id: string;
  trigger: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  fetched: number;
  classified: number;
  skipped: number;
  failed: number;
  remaining: number;
  error: string | null;
}

export interface FailedEmailView {
  id: string;
  subject: string;
  fromAddress: string;
  attempts: number;
  lastError: string | null;
  updatedAt: string;
}

export interface StatusPage extends SyncStatus {
  byCategory: Record<Category, number>;
  byStage: Record<Stage, number>;
  /** Board cards = Application rows. */
  cards: number;
  recentRuns: SyncRunView[];
  /** Finished runs in the last 24h; `locked` runs are not counted. Duration is averaged over successful runs. */
  runStats24h: { runs: number; success: number; errors: number; fetched: number; classified: number; avgDurationMs: number | null };
  geminiDaily: { days: Array<{ date: string; used: number }>; limit: number; fallbackModel: string | null };
  geminiCalls24h: { total: number; ok: number; failed: number; fallback: number; byModel: Record<string, number>; avgLatencyMs: number | null };
  failedEmails: FailedEmailView[];
  account: { email: string | null; connected: boolean; lastSyncedAt: string | null; historySet: boolean; watchExpiry: string | null; pushConfigured: boolean };
  schedule: { syncCron: string; digestCron: string; nextSyncAt: string | null; nextDigestAt: string | null };
  lastDigest: { date: string; emailedAt: string | null } | null;
}

const zeroed = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/** Resolve a query, logging and returning `fallback` if it fails, so one bad query cannot blank the page. */
async function settle<T>(p: PromiseLike<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch (e) {
    console.warn("[status] query failed:", e instanceof Error ? e.message.split("\n")[0] : e);
    return fallback;
  }
}

/** Everything the /status page shows. Never throws: each section degrades to empty values on error. */
export async function getStatusPage(now: Date = new Date()): Promise<StatusPage> {
  const base = await getSyncStatus(now);
  const tz = base.timezone;
  const since = new Date(now.getTime() - DAY_MS);
  const today = dayKey(now, tz);
  const dayKeys = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const sCron = syncCron();
  const dCron = digestCron();

  const [byCat, byStageRows, runs, runs24, usageRows, calls24, failed, account, digest] = await Promise.all([
    settle(db.email.groupBy({ by: ["category"], where: { status: "classified" }, _count: true }), []),
    settle(db.application.groupBy({ by: ["stage"], _count: true }), []),
    settle(db.syncRun.findMany({ orderBy: { startedAt: "desc" }, take: RUN_HISTORY }), []),
    settle(
      db.syncRun.findMany({
        where: { startedAt: { gte: since }, status: { in: ["success", "error"] } },
        select: { status: true, fetched: true, classified: true, startedAt: true, finishedAt: true },
        take: MAX_AGG_ROWS,
      }),
      [],
    ),
    settle(db.geminiUsage.findMany({ where: { date: { in: dayKeys } } }), []),
    settle(
      db.geminiCall.findMany({ where: { at: { gte: since } }, select: { model: true, ok: true, fallback: true, latencyMs: true }, take: MAX_AGG_ROWS }),
      [],
    ),
    settle(
      db.email.findMany({
        where: { status: "failed" },
        orderBy: { updatedAt: "desc" },
        take: MAX_FAILED_LISTED,
        select: { id: true, subject: true, fromAddress: true, attempts: true, lastError: true, updatedAt: true },
      }),
      [],
    ),
    settle(db.account.findFirst({ orderBy: { createdAt: "asc" }, select: { email: true, historyId: true, watchExpiry: true, lastSyncedAt: true } }), null),
    settle(db.dailySummary.findFirst({ orderBy: { date: "desc" }, select: { date: true, emailedAt: true } }), null),
  ]);

  const byCategory = zeroed(CATEGORIES);
  for (const g of byCat) if (g.category && g.category in byCategory) byCategory[g.category as Category] = g._count;
  const byStage = zeroed(STAGES);
  for (const g of byStageRows) if (g.stage in byStage) byStage[g.stage as Stage] = g._count;

  const used = new Map(usageRows.map((r) => [r.date, r.count]));
  const successDurations = runs24
    .filter((r) => r.status === "success" && r.finishedAt)
    .map((r) => r.finishedAt!.getTime() - r.startedAt.getTime());
  const byModel: Record<string, number> = {};
  for (const c of calls24) byModel[c.model] = (byModel[c.model] ?? 0) + 1;

  return {
    ...base,
    byCategory,
    byStage,
    cards: Object.values(byStage).reduce((a, b) => a + b, 0),
    recentRuns: runs.map((r) => ({
      id: r.id,
      trigger: r.trigger,
      status: r.status,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      durationMs: r.finishedAt ? r.finishedAt.getTime() - r.startedAt.getTime() : null,
      fetched: r.fetched,
      classified: r.classified,
      skipped: r.skipped,
      failed: r.failed,
      remaining: r.remaining,
      error: r.error,
    })),
    runStats24h: {
      runs: runs24.length,
      success: runs24.filter((r) => r.status === "success").length,
      errors: runs24.filter((r) => r.status === "error").length,
      fetched: runs24.reduce((n, r) => n + r.fetched, 0),
      classified: runs24.reduce((n, r) => n + r.classified, 0),
      avgDurationMs: avg(successDurations),
    },
    geminiDaily: {
      days: dayKeys.map((date) => ({ date, used: used.get(date) ?? 0 })),
      limit: base.gemini.limit,
      fallbackModel: process.env.GEMINI_FALLBACK_MODEL?.trim() || null,
    },
    geminiCalls24h: {
      total: calls24.length,
      ok: calls24.filter((c) => c.ok).length,
      failed: calls24.filter((c) => !c.ok).length,
      fallback: calls24.filter((c) => c.fallback).length,
      byModel,
      avgLatencyMs: avg(calls24.flatMap((c) => (c.latencyMs === null ? [] : [c.latencyMs]))),
    },
    failedEmails: failed.map((e) => ({ ...e, updatedAt: e.updatedAt.toISOString() })),
    account: {
      email: account?.email ?? null,
      connected: base.connected,
      lastSyncedAt: base.lastSyncedAt,
      historySet: !!account?.historyId,
      watchExpiry: account?.watchExpiry?.toISOString() ?? null,
      pushConfigured: !!process.env.GMAIL_PUBSUB_TOPIC?.trim(),
    },
    schedule: { syncCron: sCron, digestCron: dCron, nextSyncAt: base.nextSyncAt, nextDigestAt: safeNextRun(dCron, now, tz) },
    lastDigest: digest ? { date: digest.date, emailedAt: digest.emailedAt?.toISOString() ?? null } : null,
  };
}
