import { db } from "./db";
import { isUniqueViolation } from "./prisma-errors";
import { dispatchTagEvent } from "./webhooks/dispatch";

const pendingWebhooks = new Set<Promise<void>>();

/** Wait (bounded) for in-flight fire-and-forget webhook dispatches, e.g. before a one-shot process exits. */
export async function drainWebhooks(timeoutMs = 15000): Promise<void> {
  if (pendingWebhooks.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.allSettled([...pendingWebhooks]).then(() => undefined), timeout]);
  clearTimeout(timer);
}

async function ensureTag(name: string, system: boolean): Promise<{ id: string }> {
  try {
    return await db.tag.upsert({ where: { name }, update: {}, create: { name, system } });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e; // concurrent upsert created it first
    return db.tag.findUniqueOrThrow({ where: { name } });
  }
}

export type TagSource = "ai" | "manual" | "webhook";

export function normalizeTag(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_\-:.]/g, "").slice(0, 48);
}

/**
 * Attach tags to an email (idempotent). Fires outgoing webhooks for tags that were newly applied.
 * Returns the normalized names that were newly applied.
 */
export async function applyTags(emailId: string, names: string[], source: TagSource): Promise<string[]> {
  const unique = [...new Set(names.map(normalizeTag).filter(Boolean))];
  const added: string[] = [];
  for (const name of unique) {
    const tag = await ensureTag(name, source === "ai");
    const existing = await db.emailTag.findUnique({ where: { emailId_tagId: { emailId, tagId: tag.id } } });
    if (existing) continue;
    try {
      await db.emailTag.create({ data: { emailId, tagId: tag.id, source } });
    } catch (e) {
      if (isUniqueViolation(e)) continue; // already applied concurrently
      throw e;
    }
    added.push(name);
  }
  // Fire-and-forget: slow/failing webhooks (up to ~3×10s each) must not block classification.
  if (added.length) {
    const p: Promise<void> = dispatchTagEvent(emailId, added)
      .catch((e) => console.error("[webhooks] dispatch failed", e))
      .finally(() => pendingWebhooks.delete(p));
    pendingWebhooks.add(p);
  }
  return added;
}

export async function removeTags(emailId: string, names: string[]): Promise<void> {
  const normalized = names.map(normalizeTag);
  await db.emailTag.deleteMany({ where: { emailId, tag: { name: { in: normalized } } } });
}
