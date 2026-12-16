import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  dailySummary: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  email: { findMany: vi.fn() },
  send: vi.fn(),
}));
vi.mock("../db", () => ({ db: { dailySummary: m.dailySummary, email: m.email } }));
vi.mock("../env", () => ({ env: { APP_TIMEZONE: "UTC" } }));
vi.mock("../gmail/send", () => ({ sendEmailToSelf: m.send }));
vi.mock("../classify/gemini", () => ({ generateMarkdown: vi.fn() }));

import { sendDailyDigest } from "./daily";

const row = (markdown: string) => ({ id: "s1", date: "2026-03-01", markdown });

beforeEach(() => {
  vi.resetAllMocks();
  m.email.findMany.mockResolvedValue([]);
  m.dailySummary.upsert.mockResolvedValue(row("fresh"));
  m.dailySummary.update.mockResolvedValue(row("fresh"));
});

describe("sendDailyDigest", () => {
  it("regenerates before sending when no date is given, ignoring a stored summary", async () => {
    m.dailySummary.findUnique.mockResolvedValue(row("stale"));
    await sendDailyDigest();
    expect(m.dailySummary.upsert).toHaveBeenCalled();
    expect(m.send.mock.calls[0][0].text).toBe("fresh");
  });
  it("regenerates when the explicit date is today in APP_TIMEZONE", async () => {
    m.dailySummary.findUnique.mockResolvedValue(row("stale"));
    await sendDailyDigest(new Date().toISOString().slice(0, 10));
    expect(m.dailySummary.upsert).toHaveBeenCalled();
    expect(m.send.mock.calls[0][0].text).toBe("fresh");
  });
  it("reuses the stored summary for an explicit date", async () => {
    m.dailySummary.findUnique.mockResolvedValue(row("stored"));
    await sendDailyDigest("2026-03-01");
    expect(m.dailySummary.upsert).not.toHaveBeenCalled();
    expect(m.send.mock.calls[0][0].text).toBe("stored");
  });
  it("generates for an explicit date with no stored summary", async () => {
    m.dailySummary.findUnique.mockResolvedValue(null);
    await sendDailyDigest("2026-03-01");
    expect(m.dailySummary.upsert).toHaveBeenCalled();
  });
});
