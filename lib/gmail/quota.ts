import { env } from "../env";

/** Gmail API quota units per call (https://developers.google.com/gmail/api/reference/quota). */
export const GMAIL_COST = { get: 5, list: 5, history: 2, profile: 1, send: 100, watch: 100 } as const;

const DEFAULT_UNITS_PER_SEC = 40;

export interface PacerOptions {
  /** Units refilled per second; a function is re-read on every call so config stays lazy. */
  unitsPerSec: number | (() => number);
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface Pacer {
  /** Resolves once `cost` units have been reserved from the bucket. */
  take(cost: number): Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Token bucket with ~1 second of burst capacity. Each caller reserves its units immediately
 * (the balance may go negative) and sleeps for its own deficit, so concurrent callers queue
 * fairly and a cost above the capacity (e.g. send = 100) still works.
 */
export function createPacer(opts: PacerOptions): Pacer {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? realSleep;
  const rate = () => (typeof opts.unitsPerSec === "function" ? opts.unitsPerSec() : opts.unitsPerSec);
  let tokens: number | null = null;
  let last = 0;

  return {
    async take(cost) {
      const perSec = rate();
      const t = now();
      if (tokens === null) tokens = perSec;
      else tokens = Math.min(perSec, tokens + ((t - last) / 1000) * perSec);
      last = t;
      tokens -= cost;
      if (tokens < 0) await sleep(Math.ceil((-tokens / perSec) * 1000));
    },
  };
}

/** Process-wide pacer shared by every Gmail call (sync, watch, send). */
export const gmailPacer: Pacer = createPacer({ unitsPerSec: () => env.GMAIL_UNITS_PER_SEC ?? DEFAULT_UNITS_PER_SEC });

// ---- error classification ----

type GaxiosLike = {
  code?: string | number;
  status?: number;
  message?: string;
  errors?: { reason?: string; message?: string }[];
  response?: {
    status?: number;
    headers?: Record<string, unknown> | { get?: (name: string) => string | null };
    data?: { error?: { errors?: { reason?: string; message?: string }[]; message?: string } };
  };
};

const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
const RATE_MESSAGE = /quota exceeded|rate limit exceeded/i;
const NETWORK_CODES = new Set([
  "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ECONNABORTED", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_SOCKET",
]);
const NETWORK_MESSAGE = /socket hang up|fetch failed|network error/i;

function httpStatus(err: GaxiosLike): number | undefined {
  const s = err.response?.status ?? err.status;
  if (typeof s === "number") return s;
  const c = typeof err.code === "number" ? err.code : /^\d{3}$/.test(String(err.code)) ? Number(err.code) : undefined;
  return c;
}

function errorDetails(err: GaxiosLike): { reason?: string; message?: string }[] {
  return [...(err.response?.data?.error?.errors ?? []), ...(err.errors ?? [])];
}

/** 429, or a 403 that Google flags as a rate/quota problem (as opposed to a real permission error). */
export function isRateLimitError(err: unknown): boolean {
  const e = (err ?? {}) as GaxiosLike;
  const status = httpStatus(e);
  if (status === 429) return true;
  if (status !== 403) return false;
  const details = errorDetails(e);
  return (
    details.some((d) => (d.reason && RATE_REASONS.has(d.reason)) || (d.message && RATE_MESSAGE.test(d.message))) ||
    RATE_MESSAGE.test(e.message ?? "") ||
    RATE_MESSAGE.test(e.response?.data?.error?.message ?? "")
  );
}

function isNetworkError(e: GaxiosLike): boolean {
  if (httpStatus(e) !== undefined) return false;
  return (typeof e.code === "string" && NETWORK_CODES.has(e.code)) || NETWORK_MESSAGE.test(e.message ?? "");
}

export function isRetryableGmailError(err: unknown): boolean {
  const e = (err ?? {}) as GaxiosLike;
  const status = httpStatus(e);
  return isRateLimitError(e) || (status !== undefined && status >= 500 && status <= 599) || isNetworkError(e);
}

const QUOTA_USER_MESSAGE =
  "Gmail rate limit reached — progress is saved; it will resume on the next sync (or click Sync now in a minute)";

/** Friendly replacement for a Gmail quota error (never the raw Google string); null for other errors. */
export function friendlyGmailError(err: unknown): string | null {
  return isRateLimitError(err) ? QUOTA_USER_MESSAGE : null;
}

function retryAfterMs(err: GaxiosLike, nowMs: number): number | null {
  const h = err.response?.headers as { get?: (n: string) => string | null } & Record<string, unknown>;
  if (!h) return null;
  const raw = typeof h.get === "function" ? h.get("retry-after") : (h["retry-after"] ?? h["Retry-After"]);
  if (raw === null || raw === undefined || raw === "") return null;
  const str = String(raw).trim();
  if (/^\d+(\.\d+)?$/.test(str)) return Math.round(Number(str) * 1000);
  const date = Date.parse(str);
  return Number.isNaN(date) ? null : Math.max(0, date - nowMs);
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Upper bound for a server-provided Retry-After. */
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
  label?: string;
}

/** Runs `fn`, retrying rate-limit / 5xx / network failures. 404 and other 4xx fail immediately. */
export async function withGmailRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 6;
  const base = opts.baseDelayMs ?? 2000;
  const cap = opts.maxDelayMs ?? 64_000;
  const maxRetryAfter = opts.maxRetryAfterMs ?? 120_000;
  const sleep = opts.sleep ?? realSleep;
  const random = opts.random ?? Math.random;
  const now = opts.now ?? Date.now;

  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxAttempts || !isRetryableGmailError(err)) throw err;
      const serverWait = retryAfterMs((err ?? {}) as GaxiosLike, now());
      const backoff = Math.min(cap, base * 2 ** (attempt - 1));
      // Jitter within [50%, 100%] of the exponential step to de-synchronise concurrent workers.
      const wait = serverWait !== null ? Math.min(serverWait, maxRetryAfter) : Math.round(backoff * (0.5 + random() * 0.5));
      console.warn(
        `[gmail] ${opts.label ?? "request"} failed (${describe(err)}); retry ${attempt}/${maxAttempts - 1} in ${(wait / 1000).toFixed(1)}s`,
      );
      await sleep(wait);
    }
  }
}

function describe(err: unknown): string {
  const e = (err ?? {}) as GaxiosLike;
  return String(httpStatus(e) ?? e.code ?? "network");
}

/** Pace then call: reserves quota units, then runs `fn` with retry. */
export async function gmailCall<T>(cost: number, fn: () => Promise<T>, label?: string): Promise<T> {
  await gmailPacer.take(cost);
  return withGmailRetry(fn, { label });
}
