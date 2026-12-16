import "dotenv/config";
import { z } from "zod";

/**
 * Zod-validated environment. Import `env` (never read process.env directly elsewhere).
 * Values are validated lazily on first access so that `next build` and unit tests
 * that don't touch a given subsystem still work.
 */
const schema = z.object({
  DATABASE_URL: z.string().default("file:./dev.db"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  /** Public tunnel URL (cloudflared/ngrok) — only needed for Gmail push. */
  PUBLIC_URL: z.string().url().optional(),
  /** Password for remote (tunnel) access. Without it every remote request is denied. */
  APP_PASSWORD: z.string().min(12).optional(),
  APP_TIMEZONE: z.string().default("UTC"),

  /** 32-byte key, base64 encoded. Generate: openssl rand -base64 32 */
  ENCRYPTION_KEY: z.string().min(40, "ENCRYPTION_KEY must be 32 bytes base64 (openssl rand -base64 32)"),

  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  /** e.g. projects/my-project/topics/classymail-gmail */
  GMAIL_PUBSUB_TOPIC: z.string().optional(),
  /** Shared secret put on the Pub/Sub push subscription URL (?token=...). */
  GMAIL_PUSH_TOKEN: z.string().min(16).optional(),

  GEMINI_API_KEY: z.string().min(1),
  GEMINI_MODEL: z.string().default("gemma-4-31b-it"),
  /** Used when the primary model is overloaded (503), unavailable (404) or out of its daily quota. */
  GEMINI_FALLBACK_MODEL: z.string().optional(),
  GEMINI_RPM: z.coerce.number().int().positive().default(10),
  GEMINI_DAILY_LIMIT: z.coerce.number().int().positive().default(900),
  CLASSIFY_BATCH_SIZE: z.coerce.number().int().min(1).max(25).default(10),

  /** Bearer token for POST /api/webhooks/incoming and the MCP sync tool. */
  INCOMING_WEBHOOK_TOKEN: z.string().min(24),

  SYNC_CRON: z.string().default("*/15 * * * *"),
  DIGEST_CRON: z.string().default("0 20 * * *"),
  DIGEST_EMAIL_TO: z.string().email().optional(),
  /** How many days back the first sync imports. */
  INITIAL_SYNC_DAYS: z.coerce.number().int().positive().default(14),
  /** Gmail quota units/sec this app spends (Google allows 250/user/sec but enforces per-minute bursts). */
  GMAIL_UNITS_PER_SEC: z.coerce.number().positive().default(40),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function getEnv(): Env {
  if (cached) return cached;
  // Treat empty strings (e.g. PUBLIC_URL="") as unset so optional fields don't fail validation.
  const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ""));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}\nSee .env.example`);
  }
  cached = parsed.data;
  return cached;
}

/** Proxy so callers can write `env.GEMINI_MODEL` while still validating lazily. */
export const env = new Proxy({} as Env, {
  get: (_t, key: string) => getEnv()[key as keyof Env],
});
