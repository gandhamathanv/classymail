import { describe, expect, it, vi } from "vitest";

vi.mock("../env", () => ({ env: { GEMINI_RPM: 2, GEMINI_DAILY_LIMIT: 100, APP_TIMEZONE: "Asia/Kolkata" } }));

import { DailyLimitError, RateLimiter, isDailyQuotaError, isRetryable, retryDelayOf, withRetry } from "./limiter";

function fakeClock(start = Date.UTC(2026, 0, 1, 6, 0, 0)) {
  let t = start;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms), sleeps: [] as number[] };
}

describe("RateLimiter", () => {
  it("waits for a slot when the RPM window is full", async () => {
    const c = fakeClock();
    const sleeps: number[] = [];
    const l = new RateLimiter({ rpm: 2, dailyLimit: 100, timeZone: "UTC", now: c.now, sleep: async (ms) => { sleeps.push(ms); c.advance(ms); } });
    await l.acquire();
    c.advance(10_000);
    await l.acquire();
    await l.acquire(); // must wait until the first stamp is 60s old
    expect(sleeps).toEqual([50_000]);
  });

  it("throws DailyLimitError at the cap and resets at local midnight", async () => {
    // 2026-01-01 18:00 UTC = 23:30 IST
    const c = fakeClock(Date.UTC(2026, 0, 1, 18, 0, 0));
    const l = new RateLimiter({ rpm: 100, dailyLimit: 2, timeZone: "Asia/Kolkata", now: c.now, sleep: c.sleep });
    await l.acquire();
    await l.acquire();
    await expect(l.acquire()).rejects.toBeInstanceOf(DailyLimitError);
    c.advance(31 * 60_000); // 00:01 IST next day
    await expect(l.acquire()).resolves.toBeUndefined();
    expect(l.usedToday).toBe(1);
  });
});

describe("withRetry", () => {
  const noSleep = { sleep: async () => {}, random: () => 0.5 };

  it("retries 429 then succeeds", async () => {
    const fn = vi.fn().mockRejectedValueOnce({ status: 429 }).mockRejectedValueOnce({ status: 503 }).mockResolvedValue("ok");
    await expect(withRetry(fn, noSleep)).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("gives up after 4 retries", async () => {
    const fn = vi.fn().mockRejectedValue({ status: 500 });
    await expect(withRetry(fn, noSleep)).rejects.toMatchObject({ status: 500 });
    expect(fn).toHaveBeenCalledTimes(5);
  });

  it("does not retry 400 or DailyLimitError", async () => {
    const bad = vi.fn().mockRejectedValue({ status: 400 });
    await expect(withRetry(bad, noSleep)).rejects.toBeDefined();
    expect(bad).toHaveBeenCalledTimes(1);
    const cap = vi.fn().mockRejectedValue(new DailyLimitError(1));
    await expect(withRetry(cap, noSleep)).rejects.toBeInstanceOf(DailyLimitError);
    expect(cap).toHaveBeenCalledTimes(1);
  });

  it("honors retryDelay and uses exponential backoff", async () => {
    const delays: number[] = [];
    const fn = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error(JSON.stringify({ error: { details: [{ retryDelay: "31s" }] } })), { status: 429 }))
      .mockRejectedValueOnce({ status: 429 })
      .mockResolvedValue("ok");
    await withRetry(fn, { random: () => 1, sleep: async (ms) => void delays.push(ms) });
    expect(delays[0]).toBe(31_000);
    expect(delays[1]).toBe(2000); // base 1000 * 2^1 with full jitter
  });

  it("parses retryDelay forms", () => {
    expect(retryDelayOf({ retryDelay: "1.5s" })).toBe(1500);
    expect(retryDelayOf({ retryDelay: 250 })).toBe(250);
    expect(retryDelayOf(new Error("plain"))).toBeUndefined();
  });
});

describe("daily quota from Gemini", () => {
  const dailyErr = Object.assign(
    new Error('{"error":{"code":429,"message":"Quota exceeded ... description: Generate content requests per day limit exceeded on Free Tier."}}'),
    { status: 429 },
  );
  const minuteErr = Object.assign(new Error('{"error":{"code":429,"message":"Resource exhausted, per minute"}}'), { status: 429 });

  it("detects a per-day 429 but not a per-minute one", () => {
    expect(isDailyQuotaError(dailyErr)).toBe(true);
    expect(isDailyQuotaError(minuteErr)).toBe(false);
    expect(isRetryable(dailyErr)).toBe(false);
    expect(isRetryable(minuteErr)).toBe(true);
  });

  it("withRetry converts a per-day 429 into DailyLimitError without retrying and calls the hook", async () => {
    const fn = vi.fn().mockRejectedValue(dailyErr);
    const hook = vi.fn();
    await expect(withRetry(fn, { sleep: async () => {}, onDailyQuotaExhausted: hook })).rejects.toBeInstanceOf(DailyLimitError);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledTimes(1);
  });
});
