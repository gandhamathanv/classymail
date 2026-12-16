import { randomUUID } from "node:crypto";
import { db } from "./db";
import { isUniqueViolation } from "./prisma-errors";
import { syncInbox } from "./gmail/sync";
import { classifyPending } from "./classify/pipeline";
import { friendlyGmailError } from "./gmail/quota";

const LOCK_NAME = "sync";
const LEASE_MS = 10 * 60 * 1000;
const HEARTBEAT_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 30 * DAY_MS;
/** A still-"running" row older than this, seen by the current lease holder, belongs to a dead process. */
const STALE_RUN_MS = 60 * 1000;
const MAX_ERROR_CHARS = 500;

export type SyncTrigger = "cron" | "manual" | "push" | "webhook" | "mcp" | "backfill";

let running: Promise<RunResult> | null = null;
/** Holder id of the lease this process currently holds (for release on shutdown), and whether it is still ours. */
let heldHolder: string | null = null;
let leaseHeld = false;
let lastPruneAt = 0;

export type RunResult = {
  fetched: number;
  classified: number;
  skipped: number;
  failed: number;
  remaining: number;
  /** True when another process holds the lease; nothing was run and all counts are zero. */
  locked?: boolean;
};

/** Try to take the cross-process lease. Expired leases (crashed holders) can be taken over. */
async function acquireLease(holder: string): Promise<boolean> {
  try {
    await db.jobLock.create({ data: { name: LOCK_NAME, holder, expiresAt: new Date(0) } });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e; // row already exists (or another process just created it)
  }
  const now = new Date();
  const { count } = await db.jobLock.updateMany({
    where: { name: LOCK_NAME, OR: [{ expiresAt: { lt: now } }, { holder }] },
    data: { holder, expiresAt: new Date(now.getTime() + LEASE_MS) },
  });
  return count === 1;
}

/** Renew the lease. Returns false if it was lost (taken over) or could not be renewed. */
async function extendLease(holder: string): Promise<boolean> {
  try {
    const { count } = await db.jobLock.updateMany({
      where: { name: LOCK_NAME, holder },
      data: { expiresAt: new Date(Date.now() + LEASE_MS) },
    });
    if (count !== 1) {
      console.warn("[jobs] lost the sync lease while running");
      return false;
    }
    return true;
  } catch (e) {
    console.error("[jobs] lease heartbeat failed", e);
    return false;
  }
}

async function releaseLease(holder: string): Promise<void> {
  try {
    await db.jobLock.updateMany({ where: { name: LOCK_NAME, holder }, data: { expiresAt: new Date(0) } });
  } catch (e) {
    console.error("[jobs] lease release failed", e); // lease simply expires on its own
  }
}

/** Release the lease if this process holds it (called from the worker's signal handlers). */
export async function releaseHeldLease(): Promise<void> {
  if (heldHolder) await releaseLease(heldHolder);
  leaseHeld = false;
}

type Counts = Omit<RunResult, "locked">;
const ZERO: Counts = { fetched: 0, classified: 0, skipped: 0, failed: 0, remaining: 0 };

/** Insert the "running" SyncRun row. Run history is best-effort: a failure here must never break the sync. */
async function startRun(trigger: SyncTrigger): Promise<string | null> {
  try {
    return (await db.syncRun.create({ data: { trigger, status: "running" }, select: { id: true } })).id;
  } catch (e) {
    console.warn("[jobs] could not record sync run start:", e instanceof Error ? e.message.split("\n")[0] : e);
    return null;
  }
}

async function finishRun(id: string | null, status: "success" | "error" | "locked", counts: Counts, error?: string): Promise<void> {
  if (!id) return;
  try {
    await db.syncRun.update({
      where: { id },
      data: {
        status,
        finishedAt: new Date(),
        fetched: counts.fetched,
        classified: counts.classified,
        skipped: counts.skipped,
        failed: counts.failed,
        remaining: counts.remaining,
        error: error ? error.slice(0, MAX_ERROR_CHARS) : null,
      },
    });
  } catch (e) {
    console.warn("[jobs] could not record sync run end:", e instanceof Error ? e.message.split("\n")[0] : e);
  }
}

/**
 * Called by the lease holder: close out "running" rows left behind by a crashed process, and (at most once a day
 * per process) delete history older than the retention window. Cheap, indexed, and never throws.
 */
async function housekeeping(currentRunId: string | null): Promise<void> {
  const now = Date.now();
  try {
    await db.syncRun.updateMany({
      where: { status: "running", startedAt: { lt: new Date(now - STALE_RUN_MS) }, ...(currentRunId ? { id: { not: currentRunId } } : {}) },
      data: { status: "error", finishedAt: new Date(now), error: "Interrupted: the process stopped before this run finished" },
    });
    if (now - lastPruneAt >= DAY_MS) {
      lastPruneAt = now;
      const cutoff = new Date(now - RETENTION_MS);
      await db.syncRun.deleteMany({ where: { startedAt: { lt: cutoff } } });
      await db.geminiCall.deleteMany({ where: { at: { lt: cutoff } } });
    }
  } catch (e) {
    console.warn("[jobs] run-history housekeeping failed:", e instanceof Error ? e.message.split("\n")[0] : e);
  }
}

/**
 * Sync new Gmail messages then classify pending ones. Single-flight within a process (concurrent callers
 * share one run, and one SyncRun row) and across processes (web, worker, MCP) via a DB lease; returns `locked: true` if another process is running.
 */
export function runSyncAndClassify(trigger: SyncTrigger = "manual"): Promise<RunResult> {
  if (running) return running;
  running = (async () => {
    const runId = await startRun(trigger);
    const progress = { fetched: 0 };
    try {
      const result = await execute(runId, progress);
      if (result.locked && trigger === "backfill" && runId) {
        // The backfill loop polls every 30s while another process holds the lease; don't log each wait.
        await db.syncRun.delete({ where: { id: runId } }).catch(() => {});
      } else {
        await finishRun(runId, result.locked ? "locked" : "success", result);
      }
      return result;
    } catch (e) {
      await finishRun(runId, "error", { ...ZERO, fetched: progress.fetched }, friendlyGmailError(e) ?? (e instanceof Error ? e.message : String(e)));
      throw e;
    } finally {
      running = null;
    }
  })();
  return running;
}

async function execute(runId: string | null, progress: { fetched: number }): Promise<RunResult> {
  const holder = randomUUID();
  if (!(await acquireLease(holder))) return { ...ZERO, locked: true };
  heldHolder = holder;
  leaseHeld = true;
  const heartbeat = setInterval(() => {
    void extendLease(holder).then((ok) => {
      if (!ok) leaseHeld = false;
    });
  }, HEARTBEAT_MS);
  heartbeat.unref();
  try {
    await housekeeping(runId);
    const { fetched } = await syncInbox();
    progress.fetched = fetched;
    const c = await classifyPending({ shouldContinue: () => leaseHeld });
    return { fetched, ...c };
  } finally {
    clearInterval(heartbeat);
    leaseHeld = false;
    await releaseLease(holder);
    heldHolder = null;
  }
}
