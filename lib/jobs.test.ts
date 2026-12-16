import { beforeEach, describe, expect, it, vi } from "vitest";

const jobLock = vi.hoisted(() => ({ create: vi.fn(), updateMany: vi.fn() }));
const syncRun = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() }));
const geminiCall = vi.hoisted(() => ({ deleteMany: vi.fn() }));
vi.mock("./db", () => ({ db: { jobLock, syncRun, geminiCall } }));
vi.mock("./gmail/sync", () => ({ syncInbox: vi.fn() }));
vi.mock("./classify/pipeline", () => ({ classifyPending: vi.fn() }));

import { syncInbox } from "./gmail/sync";
import { classifyPending } from "./classify/pipeline";
import { releaseHeldLease, runSyncAndClassify } from "./jobs";

const counts = { classified: 2, skipped: 1, failed: 0, remaining: 0 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(syncInbox).mockResolvedValue({ fetched: 3, newEmailIds: [] });
  vi.mocked(classifyPending).mockResolvedValue(counts);
  jobLock.create.mockResolvedValue({});
  syncRun.create.mockResolvedValue({ id: "run1" });
  syncRun.update.mockResolvedValue({});
  syncRun.updateMany.mockResolvedValue({ count: 0 });
  syncRun.deleteMany.mockResolvedValue({ count: 0 });
  geminiCall.deleteMany.mockResolvedValue({ count: 0 });
});

describe("runSyncAndClassify", () => {
  it("runs under the lease and releases it", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    expect(await runSyncAndClassify()).toEqual({ fetched: 3, ...counts });
    const release = jobLock.updateMany.mock.calls.at(-1)![0];
    expect(release.where.name).toBe("sync");
    expect(release.data.expiresAt.getTime()).toBe(0);
  });

  it("tolerates P2002 on create (another process created the row)", async () => {
    jobLock.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    expect((await runSyncAndClassify()).locked).toBeUndefined();
    expect(syncInbox).toHaveBeenCalled();
  });

  it("rethrows other create errors and still clears the in-process flight", async () => {
    jobLock.create.mockRejectedValueOnce(new Error("db down"));
    await expect(runSyncAndClassify()).rejects.toThrow("db down");
    jobLock.create.mockResolvedValue({});
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    await expect(runSyncAndClassify()).resolves.toMatchObject({ fetched: 3 });
  });

  it("returns locked without running when the lease is held elsewhere", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 0 });
    expect(await runSyncAndClassify()).toEqual({ fetched: 0, classified: 0, skipped: 0, failed: 0, remaining: 0, locked: true });
    expect(syncInbox).not.toHaveBeenCalled();
    expect(jobLock.updateMany).toHaveBeenCalledTimes(1);
  });

  it("releases the lease when the run throws", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    vi.mocked(syncInbox).mockRejectedValue(new Error("gmail down"));
    await expect(runSyncAndClassify()).rejects.toThrow("gmail down");
    expect(jobLock.updateMany).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight run within the process", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    const [a, b] = await Promise.all([runSyncAndClassify(), runSyncAndClassify()]);
    expect(a).toBe(b);
    expect(syncInbox).toHaveBeenCalledTimes(1);
  });

  it("passes shouldContinue to classifyPending, true while the lease is held", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    let seen: boolean | undefined;
    vi.mocked(classifyPending).mockImplementation(async (opts) => {
      seen = opts?.shouldContinue?.();
      return counts;
    });
    await runSyncAndClassify();
    expect(seen).toBe(true);
  });

  it("flips shouldContinue to false when a heartbeat finds the lease lost", async () => {
    vi.useFakeTimers();
    try {
      // acquire (has OR) succeeds; the heartbeat extend (no OR) matches no row.
      jobLock.updateMany.mockImplementation(async (a: { where: { OR?: unknown } }) => ({ count: a.where.OR ? 1 : 0 }));
      let before: boolean | undefined;
      let after: boolean | undefined;
      vi.mocked(classifyPending).mockImplementation(async (opts) => {
        before = opts?.shouldContinue?.();
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
        after = opts?.shouldContinue?.();
        return counts;
      });
      await runSyncAndClassify();
      expect([before, after]).toEqual([true, false]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SyncRun lifecycle", () => {
  it("records a running row with the trigger, then success with the counts", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    await runSyncAndClassify("webhook");
    expect(syncRun.create).toHaveBeenCalledTimes(1);
    expect(syncRun.create.mock.calls[0][0].data).toEqual({ trigger: "webhook", status: "running" });
    expect(syncRun.update).toHaveBeenCalledTimes(1);
    const { where, data } = syncRun.update.mock.calls[0][0];
    expect(where).toEqual({ id: "run1" });
    expect(data).toMatchObject({ status: "success", fetched: 3, classified: 2, skipped: 1, failed: 0, remaining: 0, error: null });
    expect(data.finishedAt).toBeInstanceOf(Date);
  });

  it("defaults the trigger to manual", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    await runSyncAndClassify();
    expect(syncRun.create.mock.calls[0][0].data.trigger).toBe("manual");
  });

  it("records error with the message (truncated to 500 chars) and the fetched count, and rethrows", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    vi.mocked(classifyPending).mockRejectedValue(new Error("x".repeat(900)));
    await expect(runSyncAndClassify("cron")).rejects.toThrow();
    const { data } = syncRun.update.mock.calls[0][0];
    expect(data.status).toBe("error");
    expect(data.fetched).toBe(3);
    expect(data.error).toHaveLength(500);
  });

  it("stores the friendly message for Gmail rate-limit errors", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    vi.mocked(syncInbox).mockRejectedValue(Object.assign(new Error("Quota exceeded"), { code: 429 }));
    await expect(runSyncAndClassify()).rejects.toThrow();
    expect(syncRun.update.mock.calls[0][0].data.error).toMatch(/rate limit/i);
  });

  it("records locked when the lease is held elsewhere", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 0 });
    await runSyncAndClassify("push");
    expect(syncRun.update.mock.calls[0][0].data).toMatchObject({ status: "locked", fetched: 0 });
  });

  it("creates only one row when a second caller joins the in-flight run", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    await Promise.all([runSyncAndClassify("cron"), runSyncAndClassify("manual")]);
    expect(syncRun.create).toHaveBeenCalledTimes(1);
    expect(syncRun.update).toHaveBeenCalledTimes(1);
  });

  it("never breaks the sync when run logging fails", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    syncRun.create.mockRejectedValue(new Error("db locked"));
    await expect(runSyncAndClassify()).resolves.toMatchObject({ fetched: 3 });
    expect(syncRun.update).not.toHaveBeenCalled();
    syncRun.create.mockResolvedValue({ id: "run2" });
    syncRun.update.mockRejectedValue(new Error("db locked"));
    await expect(runSyncAndClassify()).resolves.toMatchObject({ fetched: 3 });
  });

  it("sweeps stale running rows and prunes history older than 30 days (at most daily)", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Jump past the once-a-day prune throttle regardless of earlier tests.
      vi.setSystemTime(new Date(Date.now() + 3 * 24 * 60 * 60 * 1000));
      const now = Date.now();
      await runSyncAndClassify();
      const sweep = syncRun.updateMany.mock.calls[0][0];
      expect(sweep.where).toMatchObject({ status: "running", id: { not: "run1" } });
      expect(sweep.data.status).toBe("error");
      expect(syncRun.deleteMany.mock.calls[0][0].where.startedAt.lt.getTime()).toBe(now - 30 * 24 * 60 * 60 * 1000);
      expect(geminiCall.deleteMany.mock.calls[0][0].where.at.lt.getTime()).toBe(now - 30 * 24 * 60 * 60 * 1000);
      await runSyncAndClassify();
      expect(syncRun.deleteMany).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("releaseHeldLease", () => {
  it("does nothing when this process holds no lease", async () => {
    await releaseHeldLease();
    expect(jobLock.updateMany).not.toHaveBeenCalled();
  });

  it("releases the lease of a run in progress", async () => {
    jobLock.updateMany.mockResolvedValue({ count: 1 });
    vi.mocked(classifyPending).mockImplementation(async () => {
      jobLock.updateMany.mockClear();
      await releaseHeldLease();
      expect(jobLock.updateMany).toHaveBeenCalledTimes(1);
      expect(jobLock.updateMany.mock.calls[0][0].data.expiresAt.getTime()).toBe(0);
      return counts;
    });
    await runSyncAndClassify();
  });
});
