import type { gmail_v1 } from "googleapis";
import { db } from "../db";
import { env } from "../env";
import { getGmail } from "./client";
import { GMAIL_COST, gmailCall } from "./quota";
import { extractBody, getHeader, parseFrom } from "./parse";

const MAX_INITIAL_MESSAGES = 500;
const FETCH_CONCURRENCY = 3;
const MAX_FALLBACK_MESSAGES = 2000;
const MIN_FALLBACK_DAYS = 2;
const MAX_FALLBACK_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const SKIP_LABELS = new Set(["SPAM", "TRASH", "DRAFT", "SENT"]);

function maxHistoryId(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return BigInt(a) >= BigInt(b) ? a : b;
}

export type SyncPath = "initial" | "incremental";

/** Incremental sync needs both a cursor and a completed first sync; a watch may set the cursor before any import ran. */
export function chooseSyncPath(account: { historyId: string | null; lastSyncedAt: Date | null }): SyncPath {
  return account.historyId && account.lastSyncedAt ? "incremental" : "initial";
}

/** Days of mail to re-import after the history cursor expired: time since last sync (rounded up) plus a day of margin, within [2, 30]. */
export function fallbackWindowDays(lastSyncedAt: Date | null, now: Date = new Date()): number {
  if (!lastSyncedAt) return MAX_FALLBACK_DAYS;
  const elapsed = Math.ceil((now.getTime() - lastSyncedAt.getTime()) / DAY_MS) + 1;
  return Math.min(MAX_FALLBACK_DAYS, Math.max(MIN_FALLBACK_DAYS, elapsed));
}

function isNotFound(err: unknown): boolean {
  const e = err as { code?: number | string; status?: number };
  return e?.code === 404 || e?.code === "404" || e?.status === 404;
}

async function listRecentIds(gmail: gmail_v1.Gmail, days: number, maxMessages: number): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await gmailCall(
      GMAIL_COST.list,
      () =>
        gmail.users.messages.list({
          userId: "me",
          q: `newer_than:${days}d -in:chats`,
          maxResults: Math.min(100, maxMessages - ids.length),
          pageToken,
        }),
      "messages.list",
    );
    for (const m of data.messages ?? []) if (m.id) ids.push(m.id);
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken && ids.length < maxMessages);
  return ids;
}

async function listHistoryIds(
  gmail: gmail_v1.Gmail,
  startHistoryId: string,
): Promise<{ ids: string[]; historyId: string | null }> {
  const ids = new Set<string>();
  let historyId: string | null = null;
  let pageToken: string | undefined;
  do {
    const { data } = await gmailCall(
      GMAIL_COST.history,
      () =>
        gmail.users.history.list({
          userId: "me",
          startHistoryId,
          historyTypes: ["messageAdded"],
          pageToken,
        }),
      "history.list",
    );
    for (const h of data.history ?? []) {
      for (const added of h.messagesAdded ?? []) if (added.message?.id) ids.add(added.message.id);
    }
    historyId = maxHistoryId(historyId, data.historyId);
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);
  return { ids: [...ids], historyId };
}

/**
 * Runs `fn` over `items` with bounded concurrency. After the first failure no new items start,
 * in-flight ones are allowed to finish (so their side effects are not orphaned), then the first error is thrown.
 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  let firstError: unknown;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i]);
      } catch (err) {
        if (!failed) firstError = err;
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw firstError;
  return results;
}

async function filterUnknown(ids: string[]): Promise<string[]> {
  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db.email.findMany({
      where: { gmailId: { in: ids.slice(i, i + 500) } },
      select: { gmailId: true },
    });
    for (const r of rows) known.add(r.gmailId);
  }
  return ids.filter((id) => !known.has(id));
}

async function fetchMessage(gmail: gmail_v1.Gmail, id: string): Promise<gmail_v1.Schema$Message | null> {
  try {
    const { data } = await gmailCall(
      GMAIL_COST.get,
      () => gmail.users.messages.get({ userId: "me", id, format: "full" }),
      "messages.get",
    );
    return data;
  } catch (err) {
    if (isNotFound(err)) return null; // deleted between list and get
    throw err;
  }
}

function toEmailData(msg: gmail_v1.Schema$Message) {
  const headers = msg.payload?.headers;
  const from = parseFrom(getHeader(headers, "From"));
  const internal = msg.internalDate ? new Date(Number(msg.internalDate)) : null;
  const headerDate = getHeader(headers, "Date");
  const parsedDate = headerDate ? new Date(headerDate) : null;
  const receivedAt =
    internal && !Number.isNaN(internal.getTime())
      ? internal
      : parsedDate && !Number.isNaN(parsedDate.getTime())
        ? parsedDate
        : new Date();
  return {
    gmailId: msg.id as string,
    threadId: msg.threadId ?? (msg.id as string),
    fromAddress: from.address,
    fromName: from.name,
    subject: getHeader(headers, "Subject") ?? "",
    snippet: msg.snippet ?? "",
    bodyText: extractBody(msg.payload),
    receivedAt,
    gmailLabels: (msg.labelIds ?? []).join(","),
    status: "pending",
  };
}

/**
 * Fetch and store the given message ids (skipping ones already in the DB). Each message is
 * persisted as soon as it is fetched: if a later fetch fails for good, what was already saved
 * stays and the next run skips it.
 */
async function importIds(gmail: gmail_v1.Gmail, ids: string[]): Promise<{ fetched: number; newEmailIds: string[] }> {
  const unknown = await filterUnknown(ids);
  const results = await mapLimit(unknown, FETCH_CONCURRENCY, async (id) => {
    const msg = await fetchMessage(gmail, id);
    if (!msg?.id) return null;
    if ((msg.labelIds ?? []).some((l) => SKIP_LABELS.has(l))) return { emailId: null };
    const data = toEmailData(msg);
    const row = await db.email.upsert({
      where: { gmailId: data.gmailId },
      create: data,
      update: {},
      select: { id: true },
    });
    return { emailId: row.id };
  });
  const newEmailIds: string[] = [];
  let fetched = 0;
  for (const r of results) {
    if (!r) continue;
    fetched++;
    if (r.emailId) newEmailIds.push(r.emailId);
  }
  return { fetched, newEmailIds };
}

export const MAX_BACKFILL_DAYS = 365;
export const MAX_BACKFILL_MESSAGES = 5000;

/**
 * One-off import of older mail (e.g. the last 90 days). Does not touch the history cursor or
 * lastSyncedAt, so it can run alongside the normal incremental sync. Resumable: re-running
 * skips messages already stored. New rows are "pending" and get classified by the next sync.
 */
export async function backfillInbox(days: number): Promise<{ listed: number; fetched: number; newEmailIds: string[] }> {
  const window = Math.min(MAX_BACKFILL_DAYS, Math.max(1, Math.floor(days)));
  const { gmail } = await getGmail();
  const ids = await listRecentIds(gmail, window, MAX_BACKFILL_MESSAGES);
  const { fetched, newEmailIds } = await importIds(gmail, ids);
  return { listed: ids.length, fetched, newEmailIds };
}

export async function syncInbox(): Promise<{ fetched: number; newEmailIds: string[] }> {
  const { gmail, email } = await getGmail();
  const account = await db.account.findUniqueOrThrow({ where: { email } });

  let ids: string[];
  let cursor: string | null;
  if (chooseSyncPath(account) === "incremental" && account.historyId) {
    try {
      const h = await listHistoryIds(gmail, account.historyId);
      ids = h.ids;
      cursor = maxHistoryId(account.historyId, h.historyId);
    } catch (err) {
      if (!isNotFound(err)) throw err;
      // History id expired: re-import everything since the last sync (filterUnknown dedups).
      const profile = await gmailCall(GMAIL_COST.profile, () => gmail.users.getProfile({ userId: "me" }), "getProfile");
      ids = await listRecentIds(gmail, fallbackWindowDays(account.lastSyncedAt), MAX_FALLBACK_MESSAGES);
      cursor = profile.data.historyId ?? account.historyId;
    }
  } else {
    // Read the profile first so messages arriving during the listing are not missed.
    const profile = await gmailCall(GMAIL_COST.profile, () => gmail.users.getProfile({ userId: "me" }), "getProfile");
    ids = await listRecentIds(gmail, env.INITIAL_SYNC_DAYS, MAX_INITIAL_MESSAGES);
    cursor = profile.data.historyId ?? null;
  }

  const { fetched, newEmailIds } = await importIds(gmail, ids);

  await db.account.update({
    where: { id: account.id },
    data: { historyId: maxHistoryId(account.historyId, cursor), lastSyncedAt: new Date() },
  });
  return { fetched, newEmailIds };
}
