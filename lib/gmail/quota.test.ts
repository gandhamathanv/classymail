import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../env", () => ({ env: { GMAIL_UNITS_PER_SEC: 40 } }));

import { createPacer, friendlyGmailError, withGmailRetry } from "./quota";

function fakeClock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}

describe("createPacer", () => {
  it("allows a 1s burst then paces at the configured rate", async () => {
    const clock = fakeClock();
    const pacer = createPacer({ unitsPerSec: 40, ...clock });
    for (let i = 0; i < 20; i++) await pacer.take(5); // 100 units
    // 40 units are free (burst), the remaining 60 take 60/40 = 1.5s
    expect(clock.now()).toBeGreaterThanOrEqual(1500);
    expect(clock.now()).toBeLessThanOrEqual(1520);
  });

  it("takes about 2.5s for 100 units when the burst is already spent", async () => {
    const clock = fakeClock();
    const pacer = createPacer({ unitsPerSec: 40, ...clock });
    await pacer.take(40);
    const start = clock.now();
    for (let i = 0; i < 20; i++) await pacer.take(5);
    expect(clock.now() - start).toBeGreaterThanOrEqual(2500);
    expect(clock.now() - start).toBeLessThanOrEqual(2520);
  });

  it("refills while idle but never beyond one second of capacity", async () => {
    const clock = fakeClock();
    const pacer = createPacer({ unitsPerSec: 40, ...clock });
    await pacer.take(40);
    clock.sleep(60_000); // idle a minute
    clock.sleeps.length = 0;
    await pacer.take(40);
    expect(clock.sleeps).toEqual([]);
    await pacer.take(20);
    expect(clock.sleeps).toEqual([500]);
  });

  it("handles a cost above the burst capacity", async () => {
    const clock = fakeClock();
    const pacer = createPacer({ unitsPerSec: 40, ...clock });
    await pacer.take(100);
    expect(clock.sleeps).toEqual([1500]);
  });
});

function gaxiosError(status: number, extra: Record<string, unknown> = {}) {
  const { headers, reason, ...rest } = extra as { headers?: Record<string, string>; reason?: string; [k: string]: unknown };
  return Object.assign(new Error(`HTTP ${status}`), {
    code: status,
    response: { status, headers: headers ?? {}, data: { error: { errors: reason ? [{ reason }] : [] } } },
    ...rest,
  });
}

describe("withGmailRetry", () => {
  afterEach(() => vi.restoreAllMocks());
  const opts = () => ({ sleep: vi.fn(async () => {}), random: () => 1 });

  it("retries on 429 and returns the eventual result", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const o = opts();
    const fn = vi.fn().mockRejectedValueOnce(gaxiosError(429)).mockResolvedValue("ok");
    await expect(withGmailRetry(fn, o)).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(o.sleep).toHaveBeenCalledWith(2000);
  });

  it("retries on 403 rateLimitExceeded and userRateLimitExceeded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const reason of ["rateLimitExceeded", "userRateLimitExceeded"]) {
      const fn = vi.fn().mockRejectedValueOnce(gaxiosError(403, { reason })).mockResolvedValue("ok");
      await expect(withGmailRetry(fn, opts())).resolves.toBe("ok");
      expect(fn).toHaveBeenCalledTimes(2);
    }
  });

  it("retries on a 403 whose message says Quota exceeded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = Object.assign(
      new Error("Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'"),
      { code: 403, response: { status: 403, headers: {}, data: {} } },
    );
    const fn = vi.fn().mockRejectedValueOnce(err).mockResolvedValue("ok");
    await expect(withGmailRetry(fn, opts())).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("retries on 5xx and network errors", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fn = vi
      .fn()
      .mockRejectedValueOnce(gaxiosError(503))
      .mockRejectedValueOnce(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }))
      .mockResolvedValue("ok");
    await expect(withGmailRetry(fn, opts())).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("honors Retry-After (plain headers and Headers instances)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const o = opts();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(gaxiosError(429, { headers: { "retry-after": "7" } }))
      .mockRejectedValueOnce(
        Object.assign(gaxiosError(429), { response: { status: 429, headers: new Headers({ "Retry-After": "3" }), data: {} } }),
      )
      .mockResolvedValue("ok");
    await withGmailRetry(fn, o);
    expect(o.sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([7000, 3000]);
  });

  it("uses exponential backoff capped at 64s with jitter, and logs each retry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sleep = vi.fn(async () => {});
    const fn = vi.fn().mockRejectedValue(gaxiosError(500));
    await expect(withGmailRetry(fn, { sleep, random: () => 1, maxAttempts: 8 })).rejects.toThrow();
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([2000, 4000, 8000, 16000, 32000, 64000, 64000]);
    expect(warn).toHaveBeenCalledTimes(7);
    expect(warn.mock.calls[0][0]).toContain("2.0s");
    const low = vi.fn(async () => {});
    await expect(withGmailRetry(vi.fn().mockRejectedValue(gaxiosError(500)), { sleep: low, random: () => 0, maxAttempts: 2 })).rejects.toThrow();
    expect(low).toHaveBeenCalledWith(1000);
  });

  it("does not retry 404, other 4xx, or a plain 403", async () => {
    for (const err of [gaxiosError(404), gaxiosError(400), gaxiosError(401), gaxiosError(403, { reason: "forbidden" })]) {
      const fn = vi.fn().mockRejectedValue(err);
      const o = opts();
      await expect(withGmailRetry(fn, o)).rejects.toBe(err);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(o.sleep).not.toHaveBeenCalled();
    }
  });

  it("gives up after the max number of attempts", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = gaxiosError(429);
    const fn = vi.fn().mockRejectedValue(err);
    await expect(withGmailRetry(fn, opts())).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(6);
  });
});

describe("friendlyGmailError", () => {
  it("replaces quota errors and leaves others alone", () => {
    const msg = friendlyGmailError(gaxiosError(429));
    expect(msg).toContain("Gmail rate limit reached");
    expect(msg).not.toContain("Quota exceeded");
    expect(friendlyGmailError(gaxiosError(404))).toBeNull();
    expect(friendlyGmailError(new Error("boom"))).toBeNull();
  });
});
