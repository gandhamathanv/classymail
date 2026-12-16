export type GeminiPurpose = "classify" | "digest";

export interface GeminiCallRecord {
  model: string;
  purpose: GeminiPurpose;
  ok: boolean;
  fallback: boolean;
  latencyMs: number;
  emails?: number;
  error?: string;
}

const MAX_ERROR_CHARS = 300;

/**
 * Persist one Gemini request attempt for the status page. Never rejects: the DB is imported lazily
 * (like the limiter) and a logging failure must not affect classification. Callers do not await it.
 */
export async function recordGeminiCall(rec: GeminiCallRecord): Promise<void> {
  try {
    const { db } = await import("../db");
    await db.geminiCall.create({
      data: {
        model: rec.model,
        purpose: rec.purpose,
        ok: rec.ok,
        fallback: rec.fallback,
        latencyMs: Math.round(rec.latencyMs),
        emails: rec.emails ?? null,
        error: rec.error ? rec.error.slice(0, MAX_ERROR_CHARS) : null,
      },
    });
  } catch (e) {
    console.warn("[gemini] could not record call:", e instanceof Error ? e.message.split("\n")[0] : e);
  }
}
