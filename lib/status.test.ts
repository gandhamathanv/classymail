import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  groupBy: vi.fn(),
  count: vi.fn(),
  account: vi.fn(),
  lock: vi.fn(),
  usage: vi.fn(),
  usageMany: vi.fn(),
  appGroup: vi.fn(),
  runs: vi.fn(),
  calls: vi.fn(),
  emails: vi.fn(),
  summary: vi.fn(),
}));
vi.mock("./db", () => ({
  db: {
    email: { groupBy: mocks.groupBy, count: mocks.count, findMany: mocks.emails },
    account: { findFirst: mocks.account },
    jobLock: { findUnique: mocks.lock },
    geminiUsage: { findUnique: mocks.usage, findMany: mocks.usageMany },
    application: { groupBy: mocks.appGroup },
    syncRun: { findMany: mocks.runs },
    geminiCall: { findMany: mocks.calls },
    dailySummary: { findFirst: mocks.summary },
  },
}));

import { CATEGORIES, PRIORITY_CATEGORIES, STAGES } from "./categories";
import { describeCron, getStatusPage, getSyncStatus, nextCronRun } from "./status";

const NOW = new Date("2026-12-16T08:37:00.000Z"); // 14:07 in Asia/Kolkata

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_TIMEZONE", "Asia/Kolkata");
  vi.stubEnv("SYNC_CRON", "*/15 * * * *");
  vi.stubEnv("GEMINI_DAILY_LIMIT", "10000");
  vi.stubEnv("GEMINI_MODEL", "test-model");
  mocks.groupBy.mockResolvedValue([]);
  mocks.count.mockResolvedValue(0);
  mocks.account.mockResolvedValue(null);
  mocks.lock.mockResolvedValue(null);
  mocks.usage.mockResolvedValue(null);
  mocks.usageMany.mockResolvedValue([]);
  mocks.appGroup.mockResolvedValue([]);
  mocks.runs.mockResolvedValue([]);
  mocks.calls.mockResolvedValue([]);
  mocks.emails.mockResolvedValue([]);
  mocks.summary.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

describe("getSyncStatus", () => {
  it("maps groupBy counts and defaults missing statuses to 0", async () => {
    mocks.groupBy.mockResolvedValue([
      { status: "classified", _count: 120 },
      { status: "pending", _count: 7 },
    ]);
    const s = await getSyncStatus(NOW);
    expect(s.counts).toEqual({ classified: 120, pending: 7, failed: 0, skipped: 0, total: 127 });
    expect(mocks.groupBy).toHaveBeenCalledTimes(1);
    expect(mocks.groupBy).toHaveBeenCalledWith({ by: ["status"], _count: true });
  });

  it("counts priority emails among classified ones only", async () => {
    mocks.count.mockResolvedValue(42);
    const s = await getSyncStatus(NOW);
    expect(s.priority).toBe(42);
    expect(mocks.count).toHaveBeenCalledWith({
      where: { status: "classified", category: { in: PRIORITY_CATEGORIES } },
    });
  });

  it("reports syncing only while the sync lease is unexpired", async () => {
    mocks.lock.mockResolvedValue({ name: "sync", holder: "x", expiresAt: new Date(NOW.getTime() + 60_000) });
    expect((await getSyncStatus(NOW)).syncing).toBe(true);
    mocks.lock.mockResolvedValue({ name: "sync", holder: "x", expiresAt: new Date(NOW.getTime() - 1) });
    expect((await getSyncStatus(NOW)).syncing).toBe(false);
    mocks.lock.mockResolvedValue({ name: "sync", holder: "", expiresAt: new Date(0) });
    expect((await getSyncStatus(NOW)).syncing).toBe(false);
    mocks.lock.mockResolvedValue(null);
    expect((await getSyncStatus(NOW)).syncing).toBe(false);
  });

  it("computes nextSyncAt from SYNC_CRON", async () => {
    expect((await getSyncStatus(NOW)).nextSyncAt).toBe("2026-12-16T08:45:00.000Z");
    vi.stubEnv("SYNC_CRON", "7 * * * *");
    expect((await getSyncStatus(NOW)).nextSyncAt).toBe("2026-12-16T09:37:00.000Z");
    vi.stubEnv("SYNC_CRON", "1,5 * * * *");
    expect((await getSyncStatus(NOW)).nextSyncAt).toBeNull();
  });

  it("returns zeros and nulls (no throw) when there is no account", async () => {
    const s = await getSyncStatus(NOW);
    expect(s.connected).toBe(false);
    expect(s.lastSyncedAt).toBeNull();
    expect(s.counts.total).toBe(0);
    expect(s.gemini).toEqual({ used: 0, limit: 10000, model: "test-model" });
  });

  it("reports account and gemini usage when present", async () => {
    const last = new Date("2026-12-16T08:30:00.000Z");
    mocks.account.mockResolvedValue({ lastSyncedAt: last });
    mocks.usage.mockResolvedValue({ date: "2026-12-16", count: 12 });
    const s = await getSyncStatus(NOW);
    expect(s.connected).toBe(true);
    expect(s.lastSyncedAt).toBe(last.toISOString());
    expect(s.gemini.used).toBe(12);
  });

  it("falls back to defaults when env is missing and survives DB errors", async () => {
    vi.stubEnv("GEMINI_DAILY_LIMIT", "");
    vi.stubEnv("GEMINI_MODEL", "");
    vi.stubEnv("SYNC_CRON", "");
    mocks.groupBy.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = await getSyncStatus(NOW);
    expect(s.gemini.limit).toBe(900);
    expect(s.gemini.model).toBeTruthy();
    expect(s.connected).toBe(false);
    expect(s.nextSyncAt).toBe("2026-12-16T08:45:00.000Z");
  });
});

describe("nextCronRun", () => {
  const next = (expr: string, now = NOW) => nextCronRun(expr, now, "Asia/Kolkata")?.toISOString() ?? null;

  it("steps to the next slot, strictly after now", () => {
    expect(next("*/15 * * * *")).toBe("2026-12-16T08:45:00.000Z"); // 14:07 -> 14:15
    expect(next("*/15 * * * *", new Date("2026-12-16T08:45:00.000Z"))).toBe("2026-12-16T09:00:00.000Z");
    expect(next("*/10 * * * *", new Date("2026-12-16T08:55:30.000Z"))).toBe("2026-12-16T09:00:00.000Z");
  });

  it("handles a fixed minute, before and after it", () => {
    expect(next("7 * * * *")).toBe("2026-12-16T09:37:00.000Z"); // 14:07 -> 15:07
    expect(next("30 * * * *")).toBe("2026-12-16T09:00:00.000Z"); // 14:07 -> 14:30
  });

  it("handles the daily form M H * * *, today or tomorrow, strictly after now", () => {
    expect(next("0 20 * * *")).toBe("2026-12-16T14:30:00.000Z"); // 14:07 IST -> 20:00 IST today
    expect(next("0 8 * * *")).toBe("2026-12-17T02:30:00.000Z"); // 08:00 IST already passed -> tomorrow
    expect(next("7 14 * * *")).toBe("2026-12-17T08:37:00.000Z"); // exactly now -> a full day later
    expect(next("30 0 * * *")).toBe("2026-12-16T19:00:00.000Z"); // 00:30 IST tomorrow
  });

  it("returns null for unsupported or invalid expressions", () => {
    for (const e of ["1,5 * * * *", "0 25 * * *", "61 20 * * *", "*/5 20 * * *", "0 20 1 * *", "*/0 * * * *", "*/60 * * * *", "61 * * * *", "1,5 * * * *", "garbage", "", "* * * *"]) {
      expect(next(e)).toBeNull();
    }
  });
});

describe("getStatusPage", () => {
  it("zero-fills byCategory, byStage and the 7-day Gemini series when there is no data", async () => {
    const s = await getStatusPage(NOW);
    expect(Object.keys(s.byCategory)).toEqual(CATEGORIES);
    expect(Object.values(s.byCategory).every((n) => n === 0)).toBe(true);
    expect(Object.keys(s.byStage)).toEqual([...STAGES]);
    expect(Object.values(s.byStage).every((n) => n === 0)).toBe(true);
    expect(s.geminiDaily.days.map((d) => d.date)).toEqual([
      "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16",
    ]);
    expect(s.geminiDaily.days.every((d) => d.used === 0)).toBe(true);
    expect(s.geminiDaily.limit).toBe(10000);
    expect(s.recentRuns).toEqual([]);
    expect(s.runStats24h).toEqual({ runs: 0, success: 0, errors: 0, fetched: 0, classified: 0, avgDurationMs: null });
    expect(s.geminiCalls24h).toEqual({ total: 0, ok: 0, failed: 0, fallback: 0, byModel: {}, avgLatencyMs: null });
    expect(s.failedEmails).toEqual([]);
    expect(s.lastDigest).toBeNull();
    expect(s.account.email).toBeNull();
  });

  it("fills known counts and ignores unknown or null categories", async () => {
    mocks.groupBy.mockImplementation(async (a: { by: string[] }) =>
      a.by[0] === "category"
        ? [{ category: "receipt", _count: 3 }, { category: null, _count: 9 }, { category: "bogus", _count: 1 }]
        : [{ status: "classified", _count: 3 }],
    );
    mocks.appGroup.mockResolvedValue([{ stage: "scheduled", _count: 2 }, { stage: "done", _count: 1 }]);
    mocks.usageMany.mockResolvedValue([{ date: "2026-12-14", count: 40 }, { date: "2026-12-16", count: 7 }]);
    const s = await getStatusPage(NOW);
    expect(s.byCategory.receipt).toBe(3);
    expect(s.byCategory.other).toBe(0);
    expect(Object.keys(s.byCategory)).toHaveLength(CATEGORIES.length);
    expect(s.byStage).toMatchObject({ scheduled: 2, done: 1, new: 0 });
    expect(s.cards).toBe(3);
    expect(s.geminiDaily.days.map((d) => d.used)).toEqual([0, 0, 0, 0, 40, 0, 7]);
  });

  it("aggregates 24h run and Gemini call stats and the schedule", async () => {
    const t = (min: number) => new Date(NOW.getTime() - min * 60_000);
    mocks.runs.mockResolvedValueOnce([
      { id: "r1", trigger: "cron", status: "success", startedAt: t(10), finishedAt: new Date(t(10).getTime() + 4000), fetched: 2, classified: 2, skipped: 0, failed: 0, remaining: 0, error: null },
    ]);
    mocks.runs.mockResolvedValueOnce([
      { status: "success", fetched: 2, classified: 2, startedAt: t(10), finishedAt: new Date(t(10).getTime() + 4000) },
      { status: "success", fetched: 1, classified: 0, startedAt: t(30), finishedAt: new Date(t(30).getTime() + 2000) },
      { status: "error", fetched: 0, classified: 0, startedAt: t(50), finishedAt: t(49) },
    ]);
    mocks.calls.mockResolvedValue([
      { model: "a", ok: false, fallback: false, latencyMs: 100 },
      { model: "b", ok: true, fallback: true, latencyMs: 300 },
      { model: "b", ok: true, fallback: false, latencyMs: null },
    ]);
    vi.stubEnv("DIGEST_CRON", "0 20 * * *");
    const s = await getStatusPage(NOW);
    expect(s.recentRuns[0]).toMatchObject({ id: "r1", durationMs: 4000, startedAt: t(10).toISOString() });
    expect(s.runStats24h).toEqual({ runs: 3, success: 2, errors: 1, fetched: 3, classified: 2, avgDurationMs: 3000 });
    expect(s.geminiCalls24h).toEqual({ total: 3, ok: 2, failed: 1, fallback: 1, byModel: { a: 1, b: 2 }, avgLatencyMs: 200 });
    expect(s.schedule).toEqual({
      syncCron: "*/15 * * * *",
      digestCron: "0 20 * * *",
      nextSyncAt: "2026-12-16T08:45:00.000Z",
      nextDigestAt: "2026-12-16T14:30:00.000Z",
    });
  });

  it("does not throw when queries fail", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const k of ["groupBy", "count", "account", "lock", "usage", "usageMany", "appGroup", "runs", "calls", "emails", "summary"] as const) {
      mocks[k].mockRejectedValue(new Error("db down"));
    }
    const s = await getStatusPage(NOW);
    expect(s.counts.total).toBe(0);
    expect(s.byCategory.receipt).toBe(0);
    expect(s.geminiDaily.days).toHaveLength(7);
    expect(s.recentRuns).toEqual([]);
    expect(s.account.connected).toBe(false);
  });
});

describe("describeCron", () => {
  it("words the supported forms and passes others through", () => {
    expect(describeCron("*/15 * * * *")).toBe("every 15 minutes");
    expect(describeCron("*/1 * * * *")).toBe("every minute");
    expect(describeCron("7 * * * *")).toBe("hourly at :07");
    expect(describeCron("0 20 * * *")).toBe("daily at 20:00");
    expect(describeCron("0 9 * * 1")).toBe("0 9 * * 1");
  });
});
