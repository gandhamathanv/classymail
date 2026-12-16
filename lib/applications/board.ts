// CONTRACT — implemented by the backend builder; called by the board UI's server actions.
// Keep these exported names and signatures stable.
import { z } from "zod";
import { db } from "../db";
import type { Prisma } from "../generated/prisma/client";
import { CATEGORIES, CATEGORY_TO_STAGE, STAGES, type Category, type Stage } from "../categories";
import { setEmailCategory } from "../classify/manual";
import { isUniqueViolation } from "../prisma-errors";
import { normalizeTag } from "../tags";
import { normalizeName, recomputeApplication } from "./upsert";

export type BoardCard = {
  id: string;
  company: string;
  role: string;
  stage: Stage;
  stageSource: "ai" | "manual";
  round: number | null;
  roundName: string | null;
  notes: string | null;
  source: "email" | "manual";
  lastUpdateAt: string; // ISO
  nextEventAt: string | null; // ISO
  emailCount: number;
  manualTags: string[]; // ApplicationTag names
  emailTags: string[]; // distinct tags across its emails (excluding category tags)
  latestEmail: { id: string; subject: string; category: string | null; receivedAt: string; summary: string | null } | null;
  stale: boolean; // no update for STALE_DAYS and stage is new/in_progress/action/scheduled
};

/** A tag on the board with the number of cards carrying it (as a manual tag or on any of the card's emails). */
export type BoardTag = { name: string; count: number };

export type BoardFilters = { q?: string; tag?: string; stage?: Stage; hasRound?: boolean };

export type BoardTimelineItem = {
  emailId: string;
  receivedAt: string;
  subject: string;
  category: string | null;
  round: number | null;
  roundName: string | null;
  eventAt: string | null;
  summary: string | null;
  meetingLink: string | null;
};

export const STALE_DAYS = 21;

const DAY_MS = 86_400_000;
const STALE_STAGES: readonly Stage[] = ["new", "in_progress", "action", "scheduled"];
/** Tags derived from the classifier's category (and promotion noise) are redundant on a card. */
const HIDDEN_EMAIL_TAGS = new Set<string>([...CATEGORIES.map((c) => c.replaceAll("_", "-")), "promotion"]);

const MAX_NAME = 120;
const MAX_ROUND_NAME = 60;
const MAX_NOTES = 2000;

const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as readonly string[]).includes(v);
const isPrismaCode = (e: unknown, code: string) => typeof e === "object" && e !== null && (e as { code?: unknown }).code === code;
const emptyToNull = (v: string | null) => (v === null || v.trim() === "" ? null : v.trim());

export function isStale(stage: string, lastUpdateAt: Date, now = new Date()): boolean {
  return (STALE_STAGES as readonly string[]).includes(stage) && lastUpdateAt.getTime() < now.getTime() - STALE_DAYS * DAY_MS;
}

/** Build the Prisma filter. Stage is returned separately so per-stage counts can ignore it. */
export function buildBoardWhere(f: BoardFilters = {}): { base: Prisma.ApplicationWhereInput; full: Prisma.ApplicationWhereInput } {
  const and: Prisma.ApplicationWhereInput[] = [];
  const q = f.q?.trim();
  if (q) and.push({ OR: [{ company: { contains: q } }, { role: { contains: q } }] });
  const tag = f.tag ? normalizeTag(f.tag) : "";
  if (tag) {
    and.push({ OR: [{ tags: { some: { tag: { name: tag } } } }, { emails: { some: { tags: { some: { tag: { name: tag } } } } } }] });
  }
  if (f.hasRound) and.push({ OR: [{ round: { not: null } }, { roundName: { not: null } }] });
  const base: Prisma.ApplicationWhereInput = and.length ? { AND: and } : {};
  const full: Prisma.ApplicationWhereInput = f.stage ? { AND: [...and, { stage: f.stage }] } : base;
  return { base, full };
}

const stageIndex = (s: string) => {
  const i = (STAGES as readonly string[]).indexOf(s);
  return i === -1 ? STAGES.length : i;
};

/** Board order: stage, then soonest upcoming event (nulls last), then most recently updated. */
function compareCards(a: BoardCard, b: BoardCard): number {
  const bs = stageIndex(a.stage) - stageIndex(b.stage);
  if (bs !== 0) return bs;
  if (a.nextEventAt !== b.nextEventAt) {
    if (a.nextEventAt === null) return 1;
    if (b.nextEventAt === null) return -1;
    return a.nextEventAt < b.nextEventAt ? -1 : 1;
  }
  return a.lastUpdateAt < b.lastUpdateAt ? 1 : a.lastUpdateAt > b.lastUpdateAt ? -1 : 0;
}

const visibleEmailTag = (name: string) => !HIDDEN_EMAIL_TAGS.has(name);

/** Not paginated: a single user's board is small, and the UI needs every card per column. */
export async function getBoard(filters: BoardFilters = {}): Promise<{ cards: BoardCard[]; counts: Record<Stage, number>; allTags: BoardTag[] }> {
  const { base, full } = buildBoardWhere(filters);
  const [apps, grouped, manualLinks, emailLinks] = await Promise.all([
    db.application.findMany({
      where: full,
      include: {
        _count: { select: { emails: true } },
        tags: { include: { tag: true } },
        emails: { orderBy: { receivedAt: "desc" }, take: 1, select: { id: true, subject: true, category: true, receivedAt: true, aiSummary: true } },
      },
    }),
    db.application.groupBy({ by: ["stage"], where: base, _count: { _all: true } }),
    db.applicationTag.findMany({ select: { applicationId: true, tag: { select: { name: true } } } }),
    db.emailTag.findMany({ where: { email: { applicationId: { not: null } } }, select: { tag: { select: { name: true } }, email: { select: { applicationId: true } } } }),
  ]);

  // One batched query for the email tags of every card on the board (no N+1).
  const tagsByApp = new Map<string, Set<string>>();
  if (apps.length) {
    const rows = await db.emailTag.findMany({
      where: { email: { applicationId: { in: apps.map((a) => a.id) } } },
      include: { tag: true, email: { select: { applicationId: true } } },
    });
    for (const r of rows) {
      const appId = r.email.applicationId;
      if (!appId || !visibleEmailTag(r.tag.name)) continue;
      let set = tagsByApp.get(appId);
      if (!set) tagsByApp.set(appId, (set = new Set()));
      set.add(r.tag.name);
    }
  }

  const now = new Date();
  const cards: BoardCard[] = apps.map((a) => {
    const latest = a.emails[0];
    return {
      id: a.id,
      company: a.company,
      role: a.role,
      stage: a.stage as Stage,
      stageSource: a.stageSource === "manual" ? "manual" : "ai",
      round: a.round,
      roundName: a.roundName,
      notes: a.notes,
      source: a.source === "manual" ? "manual" : "email",
      lastUpdateAt: a.lastUpdateAt.toISOString(),
      nextEventAt: a.nextEventAt?.toISOString() ?? null,
      emailCount: a._count.emails,
      manualTags: a.tags.map((t) => t.tag.name).sort(),
      emailTags: [...(tagsByApp.get(a.id) ?? [])].sort(),
      latestEmail: latest
        ? { id: latest.id, subject: latest.subject, category: latest.category, receivedAt: latest.receivedAt.toISOString(), summary: latest.aiSummary }
        : null,
      stale: isStale(a.stage, a.lastUpdateAt, now),
    };
  });
  cards.sort(compareCards);

  const counts = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<Stage, number>;
  for (const g of grouped) if (isStage(g.stage)) counts[g.stage] = g._count._all;

  // Cards per tag across the whole board (not just the filtered view), so the tag bar stays stable while filtering.
  const cardsByTag = new Map<string, Set<string>>();
  const note = (name: string, appId: string | null) => {
    if (!appId) return;
    let set = cardsByTag.get(name);
    if (!set) cardsByTag.set(name, (set = new Set()));
    set.add(appId);
  };
  for (const r of manualLinks) note(r.tag.name, r.applicationId);
  for (const r of emailLinks) if (visibleEmailTag(r.tag.name)) note(r.tag.name, r.email.applicationId);
  const allTags: BoardTag[] = [...cardsByTag].map(([name, ids]) => ({ name, count: ids.size }));
  allTags.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { cards, counts, allTags };
}

export async function getTimeline(applicationId: string): Promise<BoardTimelineItem[]> {
  const emails = await db.email.findMany({
    where: { applicationId },
    orderBy: { receivedAt: "desc" },
    select: { id: true, receivedAt: true, subject: true, category: true, round: true, roundName: true, eventAt: true, aiSummary: true, meetingLink: true },
  });
  return emails.map((e) => ({
    emailId: e.id,
    receivedAt: e.receivedAt.toISOString(),
    subject: e.subject,
    category: e.category,
    round: e.round,
    roundName: e.roundName,
    eventAt: e.eventAt?.toISOString() ?? null,
    summary: e.aiSummary,
    meetingLink: e.meetingLink,
  }));
}

async function requireCard(id: string) {
  const app = await db.application.findUnique({ where: { id } });
  if (!app) throw new Error("Application not found");
  return app;
}

const STAGE_TO_CATEGORY: Record<Stage, Category> = {
  new: "important",
  in_progress: "update",
  action: "action_needed",
  scheduled: "meeting",
  done: "receipt",
  dismissed: "spam",
};
const STAGE_MAPPED_CATEGORIES = Object.keys(CATEGORY_TO_STAGE);

export type MoveResult = { emailId: string | null; fromCategory: string | null; toCategory: string | null };

/**
 * Manual move: sets stage, stageSource="manual", stageSetAt=now, and reclassifies the card's latest stage-mapped email
 * to match (manual classification, category tag swapped). A card without such an email only changes stage.
 * Deliberately does not re-run upsert/recompute: the manual stage must stand.
 */
export async function moveCard(id: string, stage: Stage): Promise<MoveResult> {
  if (!isStage(stage)) throw new Error(`Invalid stage: ${String(stage)}`);
  try {
    await db.application.update({ where: { id }, data: { stage, stageSource: "manual", stageSetAt: new Date() } });
  } catch (e) {
    if (isPrismaCode(e, "P2025")) throw new Error("Application not found");
    throw e;
  }
  const latest = await db.email.findFirst({
    where: { applicationId: id, category: { in: STAGE_MAPPED_CATEGORIES } },
    orderBy: { receivedAt: "desc" },
    select: { id: true, category: true },
  });
  if (!latest) return { emailId: null, fromCategory: null, toCategory: null };
  const target = STAGE_TO_CATEGORY[stage];
  if (latest.category === target) return { emailId: null, fromCategory: null, toCategory: null };
  await setEmailCategory(latest.id, target);
  return { emailId: latest.id, fromCategory: latest.category, toCategory: target };
}

const normalizedName = (min: number) => z.string().max(MAX_NAME).transform(normalizeName).pipe(z.string().min(min));
const patchSchema = z
  .object({
    company: normalizedName(1).optional(),
    role: normalizedName(0).optional(),
    round: z.number().int().min(1).max(20).nullable().optional(),
    roundName: z.string().max(MAX_ROUND_NAME).nullable().transform((v) => (v === null ? null : emptyToNull(v))).optional(),
    notes: z.string().max(MAX_NOTES).nullable().transform((v) => (v === null ? null : emptyToNull(v))).optional(),
  })
  .strict();

/**
 * Edit a card. Round/roundName/notes are set directly (manual values; a newer email may later replace the round).
 *
 * Renaming company/role so it collides with ANOTHER application's unique (company, role) MERGES the cards: this card's
 * emails and manual tags move to the existing one (which keeps its own stage/notes; notes are carried over only if the
 * target has none), this card is deleted and the target is recomputed from its emails. Any round/roundName/notes in the
 * same patch are applied to the surviving card. Returns void in both cases.
 */
export async function updateCard(
  id: string,
  patch: { company?: string; role?: string; round?: number | null; roundName?: string | null; notes?: string | null },
): Promise<void> {
  const p = patchSchema.parse(patch);
  const card = await requireCard(id);
  const company = p.company ?? card.company;
  const role = p.role ?? card.role;
  const extras = {
    ...(p.round !== undefined ? { round: p.round } : {}),
    ...(p.roundName !== undefined ? { roundName: p.roundName } : {}),
    ...(p.notes !== undefined ? { notes: p.notes } : {}),
  };

  const renamed = company !== card.company || role !== card.role;
  const target = renamed ? await db.application.findUnique({ where: { company_role: { company, role } } }) : null;
  if (!target || target.id === id) {
    await db.application.update({ where: { id }, data: { ...(renamed ? { company, role } : {}), ...extras } });
    return;
  }

  const [mine, theirs] = await Promise.all([
    db.applicationTag.findMany({ where: { applicationId: id }, select: { tagId: true } }),
    db.applicationTag.findMany({ where: { applicationId: target.id }, select: { tagId: true } }),
  ]);
  const have = new Set(theirs.map((t) => t.tagId));
  const missing = mine.filter((t) => !have.has(t.tagId));
  await db.$transaction([
    db.email.updateMany({ where: { applicationId: id }, data: { applicationId: target.id } }),
    ...(missing.length ? [db.applicationTag.createMany({ data: missing.map((t) => ({ applicationId: target.id, tagId: t.tagId })) })] : []),
    ...(card.notes && !target.notes && p.notes === undefined ? [db.application.update({ where: { id: target.id }, data: { notes: card.notes } })] : []),
    db.application.delete({ where: { id } }),
  ]);
  await recomputeApplication(target.id);
  if (Object.keys(extras).length) await db.application.updateMany({ where: { id: target.id }, data: extras });
}

/** Card tags are the user's own organization, so (unlike email tags) they deliberately do NOT fire outgoing webhooks. */
export async function setCardTags(id: string, add: string[], remove: string[]): Promise<void> {
  await requireCard(id);
  const toAdd = [...new Set(add.map(normalizeTag).filter(Boolean))];
  const toRemove = [...new Set(remove.map(normalizeTag).filter(Boolean))].filter((n) => !toAdd.includes(n));
  if (toRemove.length) await db.applicationTag.deleteMany({ where: { applicationId: id, tag: { name: { in: toRemove } } } });
  for (const name of toAdd) {
    let tag: { id: string };
    try {
      tag = await db.tag.upsert({ where: { name }, update: {}, create: { name, system: false } });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      tag = await db.tag.findUniqueOrThrow({ where: { name } });
    }
    try {
      await db.applicationTag.create({ data: { applicationId: id, tagId: tag.id } });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e; // already on the card
    }
  }
}

const createSchema = z
  .object({
    company: normalizedName(1),
    role: normalizedName(0).optional(),
    stage: z.enum(STAGES).optional(),
    notes: z.string().max(MAX_NOTES).optional(),
  })
  .strict();

/** Add an item tracked outside email (source="manual", stageSource="manual"). Returns the id (the existing card's id if (company, role) exists). */
export async function createCard(input: { company: string; role?: string; stage?: Stage; notes?: string }): Promise<string> {
  const { company, role = "", stage = "new", notes } = createSchema.parse(input);
  const where = { company_role: { company, role } };
  const existing = await db.application.findUnique({ where, select: { id: true } });
  if (existing) return existing.id;
  try {
    const created = await db.application.create({
      data: { company, role, stage, stageSource: "manual", source: "manual", notes: emptyToNull(notes ?? null), lastUpdateAt: new Date() },
      select: { id: true },
    });
    return created.id;
  } catch (e) {
    if (!isUniqueViolation(e)) throw e; // created concurrently
    return (await db.application.findUniqueOrThrow({ where, select: { id: true } })).id;
  }
}

/** Delete the card and its manual tags. Its emails stay (unlinked); a later classified email or the rebuild script can recreate an email-sourced card. */
export async function deleteCard(id: string): Promise<void> {
  await requireCard(id);
  await db.$transaction([
    db.email.updateMany({ where: { applicationId: id }, data: { applicationId: null } }),
    db.applicationTag.deleteMany({ where: { applicationId: id } }),
    db.application.delete({ where: { id } }),
  ]);
}
