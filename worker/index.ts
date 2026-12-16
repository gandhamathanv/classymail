/**
 * Background scheduler: `npm run worker` (or `npm run dev:all` alongside Next).
 *  - SYNC_CRON   (default every 15 min): Gmail sync + Gemini classification (fallback to push)
 *  - DIGEST_CRON (default 20:00):        daily summary → dashboard + email to self
 *  - hourly:                             renew Gmail push watch when close to expiry
 */
import cron from "node-cron";
import { env } from "../lib/env";
import { releaseHeldLease, runSyncAndClassify } from "../lib/jobs";
import { sendDailyDigest } from "../lib/summary/daily";
import { renewWatchIfNeeded } from "../lib/gmail/watch";
import { drainWebhooks } from "../lib/tags";
import { isConnected } from "../lib/gmail/client";
import { friendlyGmailError } from "../lib/gmail/quota";
import { backfillInbox } from "../lib/gmail/sync";

const log = (...a: unknown[]) => console.log(new Date().toISOString(), "[worker]", ...a);

async function guarded(name: string, fn: () => Promise<unknown>) {
  try {
    if (!(await isConnected())) return log(`${name}: skipped (Gmail not connected)`);
    const res = await fn();
    log(`${name}: done`, res ?? "");
  } catch (err) {
    console.error(new Date().toISOString(), `[worker] ${name} failed:`, friendlyGmailError(err) ?? (err instanceof Error ? err.message : err));
  }
}

const tz = env.APP_TIMEZONE;
const sync = () => guarded("sync", () => runSyncAndClassify("cron"));
const digest = () => guarded("digest", async () => {
  const s = await sendDailyDigest();
  return { date: s.date, emailedAt: s.emailedAt };
});
const watch = () => guarded("watch", async () => (env.GMAIL_PUBSUB_TOPIC ? { renewed: await renewWatchIfNeeded() } : "no topic"));

/**
 * Import older mail, then keep classifying until nothing is pending (or Gemini's daily cap is hit;
 * the rest stays pending and the cron picks it up later). Uses runSyncAndClassify so it shares the
 * cross-process lease with a running worker instead of classifying concurrently.
 */
const backfill = (days: number) =>
  guarded("backfill", async () => {
    log(`backfill: importing the last ${days} days…`);
    const b = await backfillInbox(days);
    log(`backfill: listed ${b.listed}, imported ${b.newEmailIds.length} new`);
    let total = 0;
    for (;;) {
      const r = await runSyncAndClassify("backfill");
      if (r.locked) {
        log("backfill: another process is classifying, waiting 30s…");
        await new Promise((res) => setTimeout(res, 30_000));
        continue;
      }
      const progressed = r.classified + r.skipped + r.failed;
      total += progressed;
      log(`backfill: classified batch (${progressed}), ${r.remaining} remaining`);
      if (r.remaining === 0 || progressed === 0) break;
    }
    return { imported: b.newEmailIds.length, processed: total };
  });

// One-shot mode: `npm run worker -- --once sync|digest|watch` or `--once backfill [days=90]`
const onceIdx = process.argv.indexOf("--once");
if (onceIdx !== -1) {
  const job = process.argv[onceIdx + 1];
  const days = Number(process.argv[onceIdx + 2] ?? 90);
  const fn = { sync, digest, watch, backfill: () => backfill(Number.isFinite(days) ? days : 90) }[
    job as "sync" | "digest" | "watch" | "backfill"
  ];
  if (!fn) { console.error("usage: --once sync|digest|watch|backfill [days]"); process.exit(1); }
  fn().then(async () => {
    await drainWebhooks();
    process.exit(0);
  });
} else {
  cron.schedule(env.SYNC_CRON, sync, { timezone: tz, name: "sync", noOverlap: true });
  cron.schedule(env.DIGEST_CRON, digest, { timezone: tz, name: "digest", noOverlap: true });
  cron.schedule("7 * * * *", watch, { timezone: tz, name: "watch", noOverlap: true });
  log(`started (tz=${tz}) sync="${env.SYNC_CRON}" digest="${env.DIGEST_CRON}"`);
  void watch().then(sync);

  const shutdown = (signal: string) => {
    log(`${signal} received, releasing lease and draining webhooks`);
    void releaseHeldLease()
      .then(() => drainWebhooks())
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
