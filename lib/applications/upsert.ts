import { db } from "../db";
import { CATEGORY_TO_STAGE, STAGE_RANK, isCategory, type Stage } from "../categories";

export interface UpsertableEmail {
  id: string;
  category: string | null;
  company: string | null;
  role: string | null;
  receivedAt: Date;
  round?: number | null;
  roundName?: string | null;
}

export type StageSource = "ai" | "manual";

function titleWord(w: string): string {
  // Keep short acronyms (TCS, IBM) and mixed-case brands (McKinsey, iOS); fix all-lower / long all-upper words.
  const lower = w === w.toLowerCase();
  const longUpper = w === w.toUpperCase() && w.length > 4 && /[A-Z]/.test(w);
  if (!lower && !longUpper) return w;
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

/** Trim, collapse whitespace and title-case each word. */
export function normalizeName(s: string | null | undefined): string {
  return (s ?? "").trim().replace(/\s+/g, " ").split(" ").map(titleWord).join(" ");
}

const isTerminal = (s: Stage) => s === "done" || s === "dismissed";

/**
 * Stage after merging an incoming email's stage.
 * Between two terminal stages (done/dismissed) the incoming one wins only if it is newer. A terminal current stage
 * is never changed by an older email. Otherwise the stage advances on higher rank, even for an older email.
 */
export function nextStage(current: Stage | null, incoming: Stage, incomingIsNewer = true): Stage {
  if (current === null) return incoming;
  if (isTerminal(current)) {
    if (!incomingIsNewer) return current;
    return isTerminal(incoming) ? incoming : current;
  }
  return STAGE_RANK[incoming] > STAGE_RANK[current] ? incoming : current;
}

export interface StageDecisionInput {
  current: Stage | null;
  currentSource: StageSource;
  stageSetAt: Date;
  incoming: Stage;
  incomingReceivedAt: Date;
  /** Whether the incoming email is at least as new as the application's lastUpdateAt. */
  incomingIsNewer: boolean;
}

/**
 * Decide the stage after an incoming email.
 * - AI-owned stage: plain nextStage rules.
 * - Manual stage: the AI may only change it when the email arrived after the manual move AND ranks strictly higher
 *   (terminal done/dismissed rules still apply); doing so hands ownership back to the AI.
 */
export function decideStage(i: StageDecisionInput): { stage: Stage; stageSource: StageSource; changed: boolean } {
  const candidate = nextStage(i.current, i.incoming, i.incomingIsNewer);
  if (i.current === null) return { stage: candidate, stageSource: "ai", changed: true };
  if (i.currentSource === "manual") {
    const mayOverride = i.incomingReceivedAt > i.stageSetAt && STAGE_RANK[i.incoming] > STAGE_RANK[i.current] && candidate !== i.current;
    return mayOverride ? { stage: candidate, stageSource: "ai", changed: true } : { stage: i.current, stageSource: "manual", changed: false };
  }
  return { stage: candidate, stageSource: "ai", changed: candidate !== i.current };
}

/**
 * Round fields after an incoming email, or null for "leave as is". An email carrying a round only applies when it is
 * at least as new as the application's last update (an older email never overwrites a newer round), and never when
 * the resulting stage is done/dismissed (the last round stays as history).
 */
export function decideRound(
  email: { round?: number | null; roundName?: string | null },
  incomingIsNewer: boolean,
  stage: Stage,
): { round: number | null; roundName: string | null } | null {
  const round = email.round ?? null;
  const roundName = email.roundName ?? null;
  if (round === null && roundName === null) return null;
  if (!incomingIsNewer || isTerminal(stage)) return null;
  return { round, roundName };
}

/**
 * Rebuild an application from the emails still linked to it: stage = highest-ranked category (the newest email
 * wins a rank tie, e.g. done vs dismissed), lastUpdateAt = newest email, nextEventAt = earliest future event.
 * Deletes the application when no linked email maps to a stage.
 */
export async function recomputeApplication(id: string): Promise<void> {
  const app = await db.application.findUnique({ where: { id }, select: { stageSource: true, source: true } });
  if (!app) return;
  const emails = await db.email.findMany({
    where: { applicationId: id },
    select: { category: true, receivedAt: true, eventAt: true, round: true, roundName: true },
  });
  const manualStage = app.stageSource === "manual";
  let stage: Stage | null = null;
  let stageAt = new Date(0);
  let lastUpdateAt = new Date(0);
  let nextEventAt: Date | null = null;
  let roundEmail: (typeof emails)[number] | null = null;
  const now = new Date();
  for (const e of emails) {
    if (e.receivedAt > lastUpdateAt) lastUpdateAt = e.receivedAt;
    if (e.eventAt && e.eventAt > now && (!nextEventAt || e.eventAt < nextEventAt)) nextEventAt = e.eventAt;
    if ((e.round !== null || e.roundName !== null) && (!roundEmail || e.receivedAt > roundEmail.receivedAt)) roundEmail = e;
    const s = e.category && isCategory(e.category) ? CATEGORY_TO_STAGE[e.category] : undefined;
    if (!s) continue;
    if (stage === null || STAGE_RANK[s] > STAGE_RANK[stage] || (STAGE_RANK[s] === STAGE_RANK[stage] && e.receivedAt > stageAt)) {
      stage = s;
      stageAt = e.receivedAt;
    }
  }
  // Hand-made cards (manual source or manual stage) survive having no stage-mapped emails.
  const keep = manualStage || app.source === "manual";
  if (stage === null && !keep) {
    await db.application.delete({ where: { id } });
    return;
  }
  const data: { stage?: Stage; lastUpdateAt?: Date; nextEventAt: Date | null; round?: number | null; roundName?: string | null } = { nextEventAt };
  if (stage !== null && !manualStage) data.stage = stage;
  if (emails.length > 0) data.lastUpdateAt = lastUpdateAt;
  if (roundEmail) {
    data.round = roundEmail.round;
    data.roundName = roundEmail.roundName;
  } else if (!keep) {
    data.round = null;
    data.roundName = null;
  }
  await db.application.update({ where: { id }, data });
}

/** Link a classified email to its (organization, topic) card, creating or advancing it. Returns the application id or null. */
export async function upsertApplication(email: UpsertableEmail): Promise<string | null> {
  if (!email.category || !isCategory(email.category)) return null;
  const incoming = CATEGORY_TO_STAGE[email.category];
  const company = normalizeName(email.company);
  if (!incoming || !company) return null;
  const role = normalizeName(email.role);

  const existing = await db.application.findUnique({ where: { company_role: { company, role } } });
  const isNewer = !existing || email.receivedAt >= existing.lastUpdateAt;
  const decision = decideStage({
    current: (existing?.stage as Stage | undefined) ?? null,
    currentSource: existing?.stageSource === "manual" ? "manual" : "ai",
    stageSetAt: existing?.stageSetAt ?? new Date(0),
    incoming,
    incomingReceivedAt: email.receivedAt,
    incomingIsNewer: isNewer,
  });
  const lastUpdateAt = existing && existing.lastUpdateAt > email.receivedAt ? existing.lastUpdateAt : email.receivedAt;
  const roundPatch = decideRound(email, isNewer, decision.stage) ?? {};
  const stageData = decision.changed ? { stage: decision.stage, stageSource: decision.stageSource, stageSetAt: new Date() } : {};

  const app = await db.application.upsert({
    where: { company_role: { company, role } },
    create: { company, role, ...stageData, stage: decision.stage, lastUpdateAt, ...roundPatch },
    update: { ...stageData, lastUpdateAt, ...roundPatch },
  });
  await db.email.update({ where: { id: email.id }, data: { applicationId: app.id } });

  const next = await db.email.aggregate({ where: { applicationId: app.id, eventAt: { gt: new Date() } }, _min: { eventAt: true } });
  await db.application.update({ where: { id: app.id }, data: { nextEventAt: next._min.eventAt } });
  return app.id;
}
