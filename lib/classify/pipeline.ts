import { db } from "../db";
import { env } from "../env";
import { applyTags } from "../tags";
import { upsertApplication } from "../applications/upsert";
import { NEEDS_REVIEW_TAG, needsReview, verifyMeetingLink } from "./guards";
import { prefilter } from "./prefilter";
import { classifyBatch, type ClassifyInput } from "./gemini";
import { DailyLimitError, limiter, markDailyQuotaExhausted, withRetry } from "./limiter";
import type { ClassificationResult } from "./schema";
import type { Email } from "../generated/prisma/client";

const MAX_ATTEMPTS = 3;
const DEFAULT_LIMIT = 100;

const eligible = { OR: [{ status: "pending" }, { status: "failed", attempts: { lt: MAX_ATTEMPTS } }] };

export const categoryTag = (category: string): string => category.replaceAll("_", "-");

function errorMessage(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 500);
}

async function markFailed(id: string, error: string): Promise<void> {
  await db.email.update({ where: { id }, data: { status: "failed", attempts: { increment: 1 }, lastError: error } });
}

async function persistResult(email: Email, r: ClassificationResult): Promise<void> {
  const updated = await db.email.update({
    where: { id: email.id },
    data: {
      status: "classified",
      category: r.category,
      company: r.company?.trim() || null,
      role: r.role?.trim() || null,
      sentiment: r.sentiment,
      eventAt: r.eventAt ? new Date(r.eventAt) : null,
      deadline: r.deadline ? new Date(r.deadline) : null,
      meetingLink: verifyMeetingLink(r.meetingLink, email),
      round: r.round,
      roundName: r.roundName,
      aiSummary: r.summary,
      confidence: r.confidence,
      classifiedBy: "gemini",
      classifiedAt: new Date(),
      lastError: null,
    },
  });
  // Side effects must not undo a successful classification (that would waste quota re-classifying).
  try {
    const tags = [categoryTag(r.category), ...r.tags, ...(needsReview(r.category, email) ? [NEEDS_REVIEW_TAG] : [])];
    await applyTags(email.id, tags, "ai");
    await upsertApplication(updated);
  } catch (e) {
    console.error(`[classify] post-processing failed for ${email.id}`, e);
    await db.email.update({ where: { id: email.id }, data: { lastError: `post-process: ${errorMessage(e)}` } });
  }
}

function toInput(e: Email): ClassifyInput {
  return { id: e.id, fromAddress: e.fromAddress, fromName: e.fromName, subject: e.subject, snippet: e.snippet, bodyText: e.bodyText, receivedAt: e.receivedAt };
}

/**
 * Classify pending (and retryable failed) emails, oldest first. Stops gracefully when the daily Gemini cap is hit,
 * or when `shouldContinue` (checked between batches) returns false, e.g. because the job lease was lost.
 */
export async function classifyPending(opts: { limit?: number; shouldContinue?: () => boolean } = {}): Promise<{ classified: number; skipped: number; failed: number; remaining: number }> {
  const totalEligible = await db.email.count({ where: eligible });
  const emails = await db.email.findMany({ where: eligible, orderBy: { receivedAt: "asc" }, take: opts.limit ?? DEFAULT_LIMIT });
  let classified = 0;
  const skipped = 0; // prefiltered mail is now classified directly; kept for the result shape
  let failed = 0;
  let processed = 0;

  const toModel: Email[] = [];
  for (const email of emails) {
    const hit = prefilter(email);
    if (!hit) {
      toModel.push(email);
      continue;
    }
    await db.email.update({
      where: { id: email.id },
      data: { status: "classified", category: hit.category, classifiedBy: "prefilter", classifiedAt: new Date(), lastError: null },
    });
    processed++;
    classified++;
    await applyTags(email.id, [categoryTag(hit.category)], "ai").catch((e) => console.error("[classify] tagging failed", e));
  }

  for (let i = 0; i < toModel.length; i += env.CLASSIFY_BATCH_SIZE) {
    if (opts.shouldContinue && !opts.shouldContinue()) {
      console.warn("[classify] stopping early: shouldContinue returned false");
      break;
    }
    const batch = toModel.slice(i, i + env.CLASSIFY_BATCH_SIZE);
    const byId = new Map(batch.map((e) => [e.id, e]));
    try {
      const outcome = await withRetry(async () => {
        await limiter.acquire();
        return classifyBatch(batch.map(toInput));
      }, { onDailyQuotaExhausted: markDailyQuotaExhausted });
      for (const r of outcome.results) {
        const email = byId.get(r.id);
        if (!email) continue;
        try {
          await persistResult(email, r);
          classified++;
        } catch (e) {
          await markFailed(email.id, errorMessage(e));
          failed++;
        }
        processed++;
      }
      for (const f of outcome.failed) {
        await markFailed(f.id, f.error);
        failed++;
        processed++;
      }
    } catch (e) {
      if (e instanceof DailyLimitError) {
        console.warn("[classify] daily Gemini limit reached; leaving the rest pending");
        break;
      }
      const msg = errorMessage(e);
      for (const email of batch) await markFailed(email.id, msg);
      failed += batch.length;
      processed += batch.length;
    }
  }

  return { classified, skipped, failed, remaining: Math.max(0, totalEligible - processed) };
}
