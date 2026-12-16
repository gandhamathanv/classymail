import { env } from "../env";

export class DailyLimitError extends Error {
  constructor(limit?: number) {
    super(limit && limit > 0 ? `Gemini daily request limit reached (${limit})` : "Gemini daily quota exhausted (reported by Gemini)");
    this.name = "DailyLimitError";
  }
}

export interface LimiterOptions {
  rpm: number;
  dailyLimit: number;
  timeZone: string;
  /** Epoch ms. Injectable for tests. */
  now?: () => number;
  /** Injectable for tests; a fake sleep should advance the fake clock. */
  sleep?: (ms: number) => Promise<void>;
}

const WINDOW_MS = 60_000;

export const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** YYYY-MM-DD of the instant in the given IANA timezone. */
export function dayKey(epochMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(epochMs));
}

/** In-process sliding-window RPM limiter plus a per-day counter (resets at midnight in the configured timezone). */
export class RateLimiter {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private stamps: number[] = [];
  private day: string;
  private used = 0;

  constructor(private readonly opts: LimiterOptions) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
    this.day = dayKey(this.now(), opts.timeZone);
  }

  /** Requests made today (in-process; resets on restart). */
  get usedToday(): number {
    this.rollDay();
    return this.used;
  }

  private rollDay(): void {
    const key = dayKey(this.now(), this.opts.timeZone);
    if (key !== this.day) {
      this.day = key;
      this.used = 0;
    }
  }

  /** Waits for an RPM slot, then counts the request. Throws DailyLimitError when the daily cap is exhausted. */
  async acquire(): Promise<void> {
    for (;;) {
      this.rollDay();
      if (this.used >= this.opts.dailyLimit) throw new DailyLimitError(this.opts.dailyLimit);
      const t = this.now();
      this.stamps = this.stamps.filter((s) => t - s < WINDOW_MS);
      if (this.stamps.length < this.opts.rpm) {
        this.stamps.push(t);
        this.used++;
        return;
      }
      await this.sleep(Math.max(1, this.stamps[0] + WINDOW_MS - t));
    }
  }
}

let instance: RateLimiter | null = null;
export function getLimiter(): RateLimiter {
  instance ??= new RateLimiter({ rpm: env.GEMINI_RPM, dailyLimit: env.GEMINI_DAILY_LIMIT, timeZone: env.APP_TIMEZONE });
  return instance;
}

/**
 * Count one Gemini request against the shared, DB-backed daily cap. The web server, worker and
 * MCP server are separate processes, so an in-memory counter alone would let them jointly exceed
 * the free-tier quota. SQLite serializes writes, so the increment is atomic.
 */
export async function consumeDailyQuota(limit: number, timeZone: string, now = Date.now()): Promise<number> {
  const { db } = await import("../db");
  const date = dayKey(now, timeZone);
  const row = await db.geminiUsage.upsert({
    where: { date },
    create: { date, count: 1 },
    update: { count: { increment: 1 } },
  });
  if (row.count > limit) {
    await db.geminiUsage.update({ where: { date }, data: { count: { decrement: 1 } } });
    throw new DailyLimitError(limit);
  }
  return row.count;
}

/**
 * Gemini's real daily quota can be lower than GEMINI_DAILY_LIMIT. When Gemini says it's exhausted,
 * pin today's shared counter at the cap so every process (web, worker, MCP) stops until tomorrow.
 */
export async function markDailyQuotaExhausted(): Promise<void> {
  const { db } = await import("../db");
  const date = dayKey(Date.now(), env.APP_TIMEZONE);
  const limit = env.GEMINI_DAILY_LIMIT;
  await db.geminiUsage.upsert({ where: { date }, create: { date, count: limit }, update: { count: limit } });
  console.warn(`[gemini] daily quota exhausted per Gemini; pausing classification until tomorrow (${date})`);
}

export async function geminiUsageToday(): Promise<{ used: number; limit: number }> {
  const { db } = await import("../db");
  const row = await db.geminiUsage.findUnique({ where: { date: dayKey(Date.now(), env.APP_TIMEZONE) } });
  return { used: row?.count ?? 0, limit: env.GEMINI_DAILY_LIMIT };
}

/** Process-wide limiter: per-process RPM window + cross-process daily cap in the DB. */
export const limiter = {
  acquire: async () => {
    await getLimiter().acquire();
    await consumeDailyQuota(env.GEMINI_DAILY_LIMIT, env.APP_TIMEZONE);
  },
};

export interface RetryOptions {
  maxRetries?: number;
  baseMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Returns [0,1). Injectable for tests. */
  random?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  /** Called once when Gemini reports the daily quota is exhausted (e.g. markDailyQuotaExhausted). */
  onDailyQuotaExhausted?: () => Promise<void> | void;
}

const TRANSIENT_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: unknown; code?: unknown; error?: { code?: unknown } } | null;
  for (const v of [e?.status, e?.code, e?.error?.code]) if (typeof v === "number") return v;
  return undefined;
}

/**
 * Gemini's 429 for an exhausted *daily* quota (e.g. "Generate content requests per day limit
 * exceeded on Free Tier"). Retrying is pointless until the quota resets, unlike a per-minute 429.
 */
export function isDailyQuotaError(err: unknown): boolean {
  if (err instanceof DailyLimitError) return true;
  if (statusOf(err) !== 429) return false;
  const text = err instanceof Error ? err.message : JSON.stringify(err ?? "");
  return /per\s*day|PerDay|RequestsPerDay/i.test(text);
}

export function isRetryable(err: unknown): boolean {
  if (err instanceof DailyLimitError) return false;
  if (isDailyQuotaError(err)) return false;
  const status = statusOf(err);
  if (status !== undefined) return status === 429 || status >= 500;
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && TRANSIENT_CODES.has(code)) return true;
  const name = (err as { name?: unknown } | null)?.name;
  return name === "AbortError" || name === "TimeoutError";
}

/** "31s", "1.5s", "500ms" or a number of ms -> ms. */
function parseDelay(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v !== "string") return undefined;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s)?$/.exec(v.trim());
  if (!m) return undefined;
  return Math.round(parseFloat(m[1]) * (m[2] === "ms" ? 1 : 1000));
}

/** Server-suggested retry delay (ms) if the error exposes one (`retryDelay`, or RetryInfo in the JSON error body). */
export function retryDelayOf(err: unknown): number | undefined {
  const direct = parseDelay((err as { retryDelay?: unknown } | null)?.retryDelay);
  if (direct !== undefined) return direct;
  const message = (err as { message?: unknown } | null)?.message;
  if (typeof message !== "string") return undefined;
  try {
    const body = JSON.parse(message) as { error?: { details?: Array<{ retryDelay?: unknown }> } };
    for (const d of body.error?.details ?? []) {
      const ms = parseDelay(d?.retryDelay);
      if (ms !== undefined) return ms;
    }
  } catch {
    // not JSON
  }
  return undefined;
}

/** Retries transient failures (429/5xx/network) up to `maxRetries` times with exponential backoff + jitter. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { maxRetries = 4, baseMs = 1000, maxDelayMs = 60_000, sleep = realSleep, random = Math.random } = opts;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      // Gemini says the day's quota is gone: surface it as DailyLimitError so callers stop
      // cleanly and leave work pending, instead of marking it failed.
      if (isDailyQuotaError(error) && !(error instanceof DailyLimitError)) {
        await opts.onDailyQuotaExhausted?.();
        throw new DailyLimitError();
      }
      if (attempt >= maxRetries || !isRetryable(error)) throw error;
      const backoff = Math.min(maxDelayMs, baseMs * 2 ** attempt);
      const jittered = backoff / 2 + random() * (backoff / 2);
      const delayMs = Math.min(maxDelayMs, Math.max(jittered, retryDelayOf(error) ?? 0));
      opts.onRetry?.({ attempt: attempt + 1, delayMs, error });
      await sleep(delayMs);
    }
  }
}
