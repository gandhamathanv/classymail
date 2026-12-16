import { formatDistanceStrict } from "date-fns";

const FALLBACK_TZ = "UTC";

/** APP_TIMEZONE read defensively (env validation may throw in the UI before .env is complete). */
export function appTimezone(): string {
  const tz = process.env.APP_TIMEZONE?.trim() || FALLBACK_TZ;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return FALLBACK_TZ;
  }
}

type DateInput = Date | string | number;
const toDate = (d: DateInput) => (d instanceof Date ? d : new Date(d));

function fmt(d: DateInput, tz: string, opts: Intl.DateTimeFormatOptions): string {
  const date = toDate(d);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...opts }).format(date);
}

/** e.g. "15 Dec, 14:30" */
export function formatDateTime(d: DateInput, tz = appTimezone()): string {
  return fmt(d, tz, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}

/** e.g. "Mon, 15 Dec 2026, 14:30" */
export function formatDateTimeLong(d: DateInput, tz = appTimezone()): string {
  return fmt(d, tz, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** e.g. "15 Dec" */
export function formatDate(d: DateInput, tz = appTimezone()): string {
  return fmt(d, tz, { day: "numeric", month: "short" });
}

/** "2 days ago" / "in 3 hours". */
export function relativeTime(d: DateInput, now: DateInput = new Date()): string {
  const date = toDate(d);
  if (Number.isNaN(date.getTime())) return "—";
  return formatDistanceStrict(date, toDate(now), { addSuffix: true });
}

/** YYYY-MM-DD of an instant in the app timezone. */
export function dayKey(d: DateInput, tz = appTimezone()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    toDate(d),
  );
}

function tzOffsetMs(at: Date, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Instant at which the given YYYY-MM-DD starts in the app timezone. */
export function startOfDay(key: string, tz = appTimezone()): Date {
  const [y, m, d] = key.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - tzOffsetMs(new Date(guess), tz);
  return new Date(guess - tzOffsetMs(new Date(first), tz));
}

/** Shift a YYYY-MM-DD key by whole days (calendar arithmetic, tz independent). */
export function addDays(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Short label for a day key, e.g. "15 Dec". */
export function dayLabel(key: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(
    new Date(`${key}T00:00:00Z`),
  );
}

/** Compact duration, e.g. "850ms", "4.2s", "2m 05s". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}
