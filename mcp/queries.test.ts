import { describe, expect, it, vi } from "vitest";
import {
  buildSearchWhere,
  getDailySummary,
  getEmail,
  listCards,
  inboxStats,
  searchEmails,
  todayInTz,
  upcomingEvents,
  type QueryDb,
} from "./queries";

const NOW = new Date("2026-03-10T06:00:00.000Z");
const mockDb = (parts: Record<string, Record<string, unknown>>) => parts as unknown as QueryDb;

describe("buildSearchWhere", () => {
  it("is empty without filters", () => {
    expect(buildSearchWhere({})).toEqual({});
    expect(buildSearchWhere({ query: "   " })).toEqual({});
  });

  it("searches subject, snippet, company, role", () => {
    expect(buildSearchWhere({ query: "google" })).toEqual({
      AND: [
        {
          OR: [
            { subject: { contains: "google" } },
            { snippet: { contains: "google" } },
            { company: { contains: "google" } },
            { role: { contains: "google" } },
          ],
        },
      ],
    });
  });

  it("combines category, sentiment, normalized tag, from and date range", () => {
    const since = new Date("2026-03-01");
    const until = new Date("2026-03-09");
    const { AND } = buildSearchWhere({
      category: "receipt",
      sentiment: "positive",
      tag: " Hot Lead ",
      from: "acme",
      since,
      until,
    }) as { AND: unknown[] };
    expect(AND).toContainEqual({ category: "receipt" });
    expect(AND).toContainEqual({ sentiment: "positive" });
    expect(AND).toContainEqual({ tags: { some: { tag: { name: "hot-lead" } } } });
    expect(AND).toContainEqual({ OR: [{ fromAddress: { contains: "acme" } }, { fromName: { contains: "acme" } }] });
    expect(AND).toContainEqual({ receivedAt: { gte: since, lte: until } });
  });
});

describe("searchEmails", () => {
  const row = {
    id: "e1",
    receivedAt: new Date("2026-03-09T10:00:00Z"),
    fromName: "Alice",
    fromAddress: "r@acme.com",
    subject: "Team sync",
    category: "meeting",
    company: "Acme",
    role: "Roadmap",
    sentiment: "positive",
    eventAt: null,
    aiSummary: "s",
    tags: [{ tag: { name: "hot" } }],
  };

  it("maps rows and clamps limit to 50", async () => {
    const findMany = vi.fn().mockResolvedValue([row]);
    const out = await searchEmails(mockDb({ email: { findMany } }), { limit: 500 });
    expect(findMany.mock.calls[0][0]).toMatchObject({ take: 50, orderBy: { receivedAt: "desc" } });
    expect(out).toEqual([
      expect.objectContaining({ id: "e1", from: "Alice <r@acme.com>", tags: ["hot"], eventAt: null }),
    ]);
  });

  it("defaults limit to 20", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await searchEmails(mockDb({ email: { findMany } }), {});
    expect(findMany.mock.calls[0][0].take).toBe(20);
  });
});

describe("getEmail", () => {
  it("returns null when missing", async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    expect(await getEmail(mockDb({ email: { findUnique } }), "x")).toBeNull();
  });

  it("truncates body to 3000 chars", async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: "e1",
      fromAddress: "a@b.c",
      fromName: null,
      bodyText: "x".repeat(5000),
      receivedAt: NOW,
      eventAt: null,
      deadline: null,
      tags: [],
      application: null,
    });
    const out = await getEmail(mockDb({ email: { findUnique } }), "e1");
    expect(out?.bodyText).toHaveLength(3000);
    expect(out?.bodyTruncated).toBe(true);
  });
});

describe("listCards", () => {
  it("filters and exposes latest subject / nextEventAt", async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: "a1",
        company: "Acme",
        role: "Roadmap",
        stage: "scheduled",
        lastUpdateAt: NOW,
        nextEventAt: new Date("2026-03-12T04:00:00Z"),
        emails: [{ subject: "Reminder 2" }],
      },
      { id: "a2", company: "B", role: "", stage: "new", lastUpdateAt: NOW, nextEventAt: null, emails: [] },
    ]);
    const out = await listCards(mockDb({ application: { findMany } }), { stage: "scheduled", company: "ac" });
    expect(findMany.mock.calls[0][0].where).toEqual({ stage: "scheduled", company: { contains: "ac" } });
    expect(out[0]).toMatchObject({ latestEmailSubject: "Reminder 2", nextEventAt: "2026-03-12T04:00:00.000Z" });
    expect(out[1]).toMatchObject({ latestEmailSubject: null, nextEventAt: null });
  });
});

describe("upcomingEvents", () => {
  it("queries the [now, now+days] window for meeting/action_needed, soonest first", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: "e1", category: "action_needed", eventAt: new Date("2026-03-11T04:30:00Z"), subject: "Test" },
    ]);
    const out = await upcomingEvents(mockDb({ email: { findMany } }), { days: 3 }, "Asia/Kolkata", NOW);
    const arg = findMany.mock.calls[0][0];
    expect(arg.where.category).toEqual({ in: ["meeting", "action_needed"] });
    expect(arg.where.eventAt).toEqual({ gte: NOW, lte: new Date("2026-03-13T06:00:00.000Z") });
    expect(arg.orderBy).toEqual({ eventAt: "asc" });
    expect(out[0].eventAtLocal).toContain("10:00");
    expect(out[0].eventAtLocal).toContain("11 Mar");
  });

  it("defaults to 7 days", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await upcomingEvents(mockDb({ email: { findMany } }), {}, "UTC", NOW);
    expect(findMany.mock.calls[0][0].where.eventAt.lte).toEqual(new Date("2026-03-17T06:00:00.000Z"));
  });
});

describe("getDailySummary", () => {
  const stored = { date: "2026-03-10", markdown: "# hi", stats: '{"a":1}' };

  it("returns stored summary without generating", async () => {
    const findUnique = vi.fn().mockResolvedValue(stored);
    const generate = vi.fn();
    const out = await getDailySummary(mockDb({ dailySummary: { findUnique } }), { date: "2026-03-10" }, "UTC", generate);
    expect(generate).not.toHaveBeenCalled();
    expect(out).toEqual({ date: "2026-03-10", markdown: "# hi", stats: { a: 1 }, generated: false });
  });

  it("generates when missing, defaulting date to today in tz", async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const generate = vi.fn().mockResolvedValue({ ...stored, stats: "not json" });
    const out = await getDailySummary(mockDb({ dailySummary: { findUnique } }), {}, "Asia/Kolkata", generate, NOW);
    expect(generate).toHaveBeenCalledWith("2026-03-10");
    expect(out).toMatchObject({ generated: true, stats: "not json" });
  });

  it("regenerate skips the lookup", async () => {
    const findUnique = vi.fn();
    const generate = vi.fn().mockResolvedValue(stored);
    await getDailySummary(mockDb({ dailySummary: { findUnique } }), { date: "2026-03-10", regenerate: true }, "UTC", generate);
    expect(findUnique).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledOnce();
  });
});

describe("todayInTz", () => {
  it("respects the timezone across the date line", () => {
    const t = new Date("2026-03-10T20:00:00Z");
    expect(todayInTz("UTC", t)).toBe("2026-03-10");
    expect(todayInTz("Asia/Kolkata", t)).toBe("2026-03-11");
  });
});

describe("inboxStats", () => {
  const mk = (cats: [string | null, number][], stages: [string, number][]) =>
    mockDb({
      email: { groupBy: vi.fn().mockResolvedValue(cats.map(([category, n]) => ({ category, _count: { _all: n } }))) },
      application: { groupBy: vi.fn().mockResolvedValue(stages.map(([stage, n]) => ({ stage, _count: { _all: n } }))) },
    });

  it("computes totals and priority rate", async () => {
    const out = await inboxStats(
      mk(
        [["meeting", 2], ["update", 1], ["receipt", 1], ["spam", 4], ["other", 10], [null, 3]],
        [["new", 5], ["scheduled", 2], ["dismissed", 4]],
      ),
      { days: 14 },
      NOW,
    );
    expect(out.categories.unclassified).toBe(3);
    expect(out.totalEmails).toBe(21);
    expect(out.totalCards).toBe(11);
    expect(out.priority).toBe(4);
    expect(out.spam).toBe(4);
    expect(out.priorityRate).toBe(0.19);
    expect(out.since).toBe("2026-02-24T06:00:00.000Z");
  });

  it("returns null rate when there are no emails", async () => {
    const out = await inboxStats(mk([], []), {}, NOW);
    expect(out.priorityRate).toBeNull();
    expect(out.days).toBe(30);
  });
});
