"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CATEGORIES, CATEGORY_META, CATEGORY_TO_STAGE, STAGES, type Category, type Stage } from "@/lib/categories";
import type { BoardTimelineItem } from "@/lib/applications/board";
import { assertLocalOrSession } from "@/lib/auth/guard";
import { getDb, uiEnv, type ActionResult } from "./_lib/data";

// Lib modules are imported lazily: they validate the whole env at import time and must not
// break unrelated actions (or page rendering) while .env is incomplete.

const idSchema = z.string().min(1).max(64);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");
const tagSchema = z.string().trim().min(1, "Tag is required").max(64);

function fail(e: unknown): ActionResult {
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Invalid input" };
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable — check your .env configuration");
  return db;
}

export async function syncNowAction(): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const { runSyncAndClassify } = await import("@/lib/jobs");
    const r = await runSyncAndClassify("manual");
    if (r.locked) return { ok: true, message: "A sync is already running in another process (worker/MCP). Try again shortly." };
    revalidatePath("/", "layout");
    return {
      ok: true,
      message: `Fetched ${r.fetched}, classified ${r.classified}, skipped ${r.skipped}, failed ${r.failed}${
        r.remaining ? `, ${r.remaining} remaining` : ""
      }`,
    };
  } catch (e) {
    const { friendlyGmailError } = await import("@/lib/gmail/quota");
    const friendly = friendlyGmailError(e);
    return friendly ? { ok: false, error: friendly } : fail(e);
  }
}

export async function generateSummaryAction(date?: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const d = date === undefined ? undefined : dateSchema.parse(date);
    const { generateDailySummary } = await import("@/lib/summary/daily");
    const s = await generateDailySummary(d);
    revalidatePath("/", "layout");
    return { ok: true, message: `Summary for ${s.date} generated` };
  } catch (e) {
    return fail(e);
  }
}

export async function emailSummaryAction(date?: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const d = date === undefined ? undefined : dateSchema.parse(date);
    const { sendDailyDigest } = await import("@/lib/summary/daily");
    const s = await sendDailyDigest(d);
    revalidatePath("/", "layout");
    return { ok: true, message: `Digest for ${s.date} emailed` };
  } catch (e) {
    return fail(e);
  }
}

export async function addTagAction(emailId: string, name: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const id = idSchema.parse(emailId);
    const tag = tagSchema.parse(name);
    const db = await requireDb();
    if (!(await db.email.findUnique({ where: { id }, select: { id: true } }))) throw new Error("Email not found");
    const { applyTags } = await import("@/lib/tags");
    const added = await applyTags(id, [tag], "manual");
    revalidatePath("/emails");
    return { ok: true, message: added.length ? `Added tag ${added[0]}` : "Tag already applied" };
  } catch (e) {
    return fail(e);
  }
}

export async function removeTagAction(emailId: string, name: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const id = idSchema.parse(emailId);
    const tag = tagSchema.parse(name);
    const { removeTags } = await import("@/lib/tags");
    await removeTags(id, [tag]);
    revalidatePath("/emails");
    return { ok: true, message: `Removed tag ${tag}` };
  } catch (e) {
    return fail(e);
  }
}

export async function setCategoryAction(emailId: string, category: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const id = idSchema.parse(emailId);
    const cat = z.enum(CATEGORIES).parse(category);
    const db = await requireDb();
    // Records the manual classification and keeps the category tag in step.
    const { setEmailCategory } = await import("@/lib/classify/manual");
    const { recomputeApplication, upsertApplication } = await import("@/lib/applications/upsert");
    const { email } = await setEmailCategory(id, cat, { source: "manual" });
    if (CATEGORY_TO_STAGE[cat]) {
      await upsertApplication(email);
    } else if (email.applicationId) {
      // The new category carries no stage: detach the email and rebuild (or drop) the application it came from.
      await db.email.update({ where: { id }, data: { applicationId: null } });
      await recomputeApplication(email.applicationId);
    }
    revalidatePath("/", "layout");
    return { ok: true, message: "Category updated" };
  } catch (e) {
    return fail(e);
  }
}

export async function reclassifyAction(emailId: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const id = idSchema.parse(emailId);
    const db = await requireDb();
    await db.email.update({ where: { id }, data: { status: "pending", attempts: 0, lastError: null } });
    revalidatePath("/", "layout");
    return { ok: true, message: "Queued for re-classification — run a sync to process it" };
  } catch (e) {
    return fail(e);
  }
}

export async function retryFailedAction(): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const { retryAllFailed } = await import("@/lib/classify/retry");
    const n = await retryAllFailed();
    revalidatePath("/", "layout");
    return { ok: true, message: n ? `Queued ${n} failed email${n === 1 ? "" : "s"} for re-classification — run a sync to process them` : "No failed emails to retry" };
  } catch (e) {
    return fail(e);
  }
}

export async function startPushAction(): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const { startWatch } = await import("@/lib/gmail/watch");
    const w = await startWatch();
    revalidatePath("/settings");
    return { ok: true, message: `Push started, expires ${w.expiration.toISOString()}` };
  } catch (e) {
    return fail(e);
  }
}

export async function stopPushAction(): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const { stopWatch } = await import("@/lib/gmail/watch");
    await stopWatch();
    revalidatePath("/settings");
    return { ok: true, message: "Push stopped" };
  } catch (e) {
    return fail(e);
  }
}

/** Returns the incoming-webhook token on demand so it is not shipped in the page payload. */
export async function revealIncomingTokenAction(): Promise<{ token: string | null }> {
  await assertLocalOrSession();
  return { token: uiEnv().incomingToken ?? null };
}

// ---- Board ----

const stageSchema = z.enum(STAGES);
const boardTagSchema = z.string().trim().min(1, "Tag is required").max(48, "Tag is too long");
const tagListSchema = z.array(boardTagSchema).max(10, "At most 10 tags at once");
const companySchema = z.string().trim().min(1, "Organization is required").max(120, "Organization is too long");
const roleSchema = z.string().trim().max(120, "Topic is too long");
const notesSchema = z.string().trim().max(2000, "Notes are too long");
const cardPatchSchema = z
  .object({
    company: companySchema.optional(),
    role: roleSchema.optional(),
    round: z.number().int("Step must be a whole number").min(1).max(20, "Step must be 1-20").nullable().optional(),
    roundName: z.string().trim().max(60, "Step name is too long").nullable().optional(),
    notes: notesSchema.nullable().optional(),
  })
  .strict();
const createCardSchema = z
  .object({ company: companySchema, role: roleSchema.optional(), stage: stageSchema.optional(), notes: notesSchema.optional() })
  .strict();

const STAGE_NAME: Record<Stage, string> = { new: "New", in_progress: "In progress", action: "Action needed", scheduled: "Scheduled", done: "Done", dismissed: "Dismissed" };

const emptyToNull = (v: string | null | undefined) => (v === undefined ? undefined : v && v.length ? v : null);

export async function moveCardAction(id: string, stage: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const cardId = idSchema.parse(id);
    const st = stageSchema.parse(stage);
    const { moveCard } = await import("@/lib/applications/board");
    const db = await requireDb();
    const card = await db.application.findUnique({ where: { id: cardId }, select: { company: true } });
    const r = await moveCard(cardId, st);
    revalidatePath("/board");
    revalidatePath("/emails");
    revalidatePath("/");
    const base = `Moved ${card?.company ?? "card"} → ${STAGE_NAME[st]}`;
    const changed = r.toCategory ? CATEGORY_META[r.toCategory as Category].label : null;
    return { ok: true, message: changed ? `${base} · latest email reclassified as ${changed}` : base };
  } catch (e) {
    return fail(e);
  }
}

export async function updateCardAction(id: string, patch: unknown): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const cardId = idSchema.parse(id);
    const p = cardPatchSchema.parse(patch);
    const { updateCard } = await import("@/lib/applications/board");
    await updateCard(cardId, { ...p, roundName: emptyToNull(p.roundName), notes: emptyToNull(p.notes) });
    revalidatePath("/board");
    return { ok: true, message: "Card saved" };
  } catch (e) {
    return fail(e);
  }
}

export async function setCardTagsAction(id: string, add: string[], remove: string[]): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const cardId = idSchema.parse(id);
    const a = tagListSchema.parse(add);
    const r = tagListSchema.parse(remove);
    const { setCardTags } = await import("@/lib/applications/board");
    await setCardTags(cardId, a, r);
    revalidatePath("/board");
    return { ok: true, message: "Tags updated" };
  } catch (e) {
    return fail(e);
  }
}

export async function createCardAction(input: unknown): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const v = createCardSchema.parse(input);
    const { createCard } = await import("@/lib/applications/board");
    await createCard({ company: v.company, role: v.role || undefined, stage: v.stage, notes: v.notes || undefined });
    revalidatePath("/board");
    return { ok: true, message: `Added ${v.company}` };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteCardAction(id: string): Promise<ActionResult> {
  try {
    await assertLocalOrSession();
    const cardId = idSchema.parse(id);
    const { deleteCard } = await import("@/lib/applications/board");
    await deleteCard(cardId);
    revalidatePath("/board");
    return { ok: true, message: "Card deleted (emails kept)" };
  } catch (e) {
    return fail(e);
  }
}

export async function getTimelineAction(id: string): Promise<{ ok: true; items: BoardTimelineItem[] } | { ok: false; error: string }> {
  try {
    await assertLocalOrSession();
    const cardId = idSchema.parse(id);
    const { getTimeline } = await import("@/lib/applications/board");
    return { ok: true, items: await getTimeline(cardId) };
  } catch (e) {
    return fail(e) as { ok: false; error: string };
  }
}
