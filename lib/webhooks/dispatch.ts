import { randomUUID } from "node:crypto";
import { Agent } from "undici";
import { db } from "../db";
import { assertSafeWebhookUrl, pinnedLookup } from "./url-guard";
import { signPayload } from "./verify";

export const MAX_ATTEMPTS = 3;
/** Delay before attempt 2 and attempt 3. */
export const BACKOFF_MS = [500, 2000];
export const REQUEST_TIMEOUT_MS = 10_000;

export type WebhookTarget = { id: string; url: string; secret: string; filter: string };

export type DeliveryResult = {
  deliveryId: string;
  status: "success" | "failed";
  responseCode: number | null;
  attempts: number;
  error: string | null;
};

/** Lowercase and treat `_`, `-` and whitespace as the same separator. */
function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}

export function matchesFilter(filter: string, tags: string[]): boolean {
  const f = filter.trim();
  if (f === "*") return true;
  const wanted = new Set(f.split(",").map(norm).filter(Boolean));
  return tags.some((t) => wanted.has(norm(t)));
}

// Lazily created so tests that mock fetch never construct it. Every connection resolves DNS through
// pinnedLookup, which rejects private addresses at connect time (no check-then-resolve race).
// `undici` is a transitive dependency (also built into Node); consider declaring it in package.json.
let agent: Agent | null = null;
function pinnedAgent(): Agent {
  return (agent ??= new Agent({ connect: { lookup: pinnedLookup as never } }));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * POST a signed event to one webhook with retries (network error / 5xx). 4xx and 3xx are final.
 * Never throws. Does not write to the DB.
 */
export async function deliverOnce(webhook: WebhookTarget, event: string, payload: unknown): Promise<DeliveryResult> {
  const deliveryId = randomUUID();
  const body = JSON.stringify(payload);
  let attempts = 0;
  let responseCode: number | null = null;
  let error: string | null = null;

  while (attempts < MAX_ATTEMPTS) {
    if (attempts > 0) await sleep(BACKOFF_MS[attempts - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]);
    attempts++;
    responseCode = null;
    let retryable = false;
    try {
      // Cheap scheme/literal-IP check; DNS rebinding is prevented by the pinned dispatcher below.
      await assertSafeWebhookUrl(webhook.url);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const res = await fetch(webhook.url, {
        // `dispatcher` is an undici extension not present in the DOM RequestInit type.
        dispatcher: pinnedAgent(),
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "ClassyMail-Webhook/1",
          "X-ClassyMail-Event": event,
          "X-ClassyMail-Delivery": deliveryId,
          "X-ClassyMail-Timestamp": timestamp,
          "X-ClassyMail-Signature": signPayload(webhook.secret, timestamp, body),
        },
        body,
      } as RequestInit);
      responseCode = res.status;
      await res.body?.cancel().catch(() => undefined);
      if (res.status >= 200 && res.status < 300) {
        return { deliveryId, status: "success", responseCode, attempts, error: null };
      }
      error = res.status >= 300 && res.status < 400 ? `Redirect (${res.status}) not followed` : `HTTP ${res.status}`;
      retryable = res.status >= 500;
    } catch (e) {
      // undici wraps connect-time guard rejections as TypeError("fetch failed") with the guard error as `cause`.
      const cause = e instanceof Error ? e.cause : undefined;
      const causeUnsafe = cause instanceof Error && cause.name === "UnsafeWebhookUrlError";
      const unsafe = (e instanceof Error && e.name === "UnsafeWebhookUrlError") || causeUnsafe;
      error = causeUnsafe ? (cause as Error).message : e instanceof Error ? e.message : String(e);
      // Guard rejections are final; network/timeout errors are retryable.
      retryable = !unsafe;
    }
    if (!retryable) break;
  }
  return { deliveryId, status: "failed", responseCode, attempts, error: error ? error.slice(0, 500) : null };
}

/** Persist the outcome of a delivery. Never throws. */
export async function recordDelivery(webhookId: string, event: string, payload: unknown, r: DeliveryResult): Promise<void> {
  try {
    await db.webhookDelivery.create({
      data: {
        webhookId,
        event,
        payload: JSON.stringify(payload),
        status: r.status,
        responseCode: r.responseCode,
        attempts: r.attempts,
        error: r.error ? r.error.slice(0, 500) : null,
      },
    });
  } catch (e) {
    console.error("[webhooks] failed to record delivery", e);
  }
}

type EmailForPayload = {
  id: string;
  gmailId: string;
  subject: string;
  fromAddress: string;
  fromName: string | null;
  company: string | null;
  role: string | null;
  category: string | null;
  sentiment: string | null;
  eventAt: Date | null;
  deadline: Date | null;
  meetingLink: string | null;
  aiSummary: string | null;
  receivedAt: Date;
  tags: { tag: { name: string } }[];
};

export function buildTagPayload(email: EmailForPayload, newTags: string[]) {
  return {
    event: "email.tagged",
    deliveredAt: new Date().toISOString(),
    tags: newTags,
    email: {
      id: email.id,
      gmailId: email.gmailId,
      subject: email.subject,
      from: email.fromName ? `${email.fromName} <${email.fromAddress}>` : email.fromAddress,
      company: email.company,
      role: email.role,
      category: email.category,
      sentiment: email.sentiment,
      eventAt: email.eventAt?.toISOString() ?? null,
      deadline: email.deadline?.toISOString() ?? null,
      meetingLink: email.meetingLink,
      summary: email.aiSummary,
      allTags: email.tags.map((t) => t.tag.name),
      receivedAt: email.receivedAt.toISOString(),
    },
  };
}

/** Sample payload used by the "send test" endpoint. */
export function sampleTagPayload() {
  return buildTagPayload(
    {
      id: "sample-email-id",
      gmailId: "sample-gmail-id",
      subject: "Team sync - Friday 3 PM",
      fromAddress: "alice@example.com",
      fromName: "Alice Example",
      company: "Example Corp",
      role: "Quarterly planning",
      category: "meeting",
      sentiment: "positive",
      eventAt: new Date(Date.now() + 2 * 86_400_000),
      deadline: null,
      meetingLink: "https://meet.example.com/abc-defg-hij",
      aiSummary: "Sample event sent by ClassyMail to test your webhook.",
      receivedAt: new Date(),
      tags: [{ tag: { name: "meeting" } }],
    },
    ["meeting"],
  );
}

/** Fire `email.tagged` to every active webhook whose filter matches. Never throws. */
export async function dispatchTagEvent(emailId: string, tags: string[]): Promise<void> {
  try {
    if (tags.length === 0) return;
    const [email, webhooks] = await Promise.all([
      db.email.findUnique({ where: { id: emailId }, include: { tags: { include: { tag: true } } } }),
      db.webhook.findMany({ where: { active: true } }),
    ]);
    if (!email) return;
    const targets = webhooks.filter((w) => matchesFilter(w.filter, tags));
    await Promise.all(
      targets.map(async (w) => {
        try {
          const payload = buildTagPayload(email, tags);
          const result = await deliverOnce(w, "email.tagged", payload);
          await recordDelivery(w.id, "email.tagged", payload, result);
        } catch (e) {
          console.error("[webhooks] delivery failed", w.id, e);
        }
      }),
    );
  } catch (e) {
    console.error("[webhooks] dispatch failed", e);
  }
}
