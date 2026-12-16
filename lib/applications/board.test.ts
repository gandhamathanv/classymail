import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  application: {
    findMany: vi.fn(), groupBy: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(),
    updateMany: vi.fn(), create: vi.fn(), delete: vi.fn(),
  },
  email: { findMany: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  emailTag: { findMany: vi.fn() },
  applicationTag: { findMany: vi.fn(), createMany: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  tag: { upsert: vi.fn(), findUniqueOrThrow: vi.fn() },
  $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
}));
const recompute = vi.hoisted(() => vi.fn());
const upsert = vi.hoisted(() => vi.fn());
const tags = vi.hoisted(() => ({ applyTags: vi.fn(), removeTags: vi.fn() }));
vi.mock("../db", () => ({ db: m }));
vi.mock("../tags", async (orig) => ({ ...(await orig<typeof import("../tags")>()), ...tags }));
vi.mock("./upsert", async (orig) => ({ ...(await orig<typeof import("./upsert")>()), recomputeApplication: recompute, upsertApplication: upsert }));

import { buildBoardWhere, createCard, deleteCard, getBoard, getTimeline, isStale, moveCard, setCardTags, STALE_DAYS, updateCard } from "./board";

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const app = (over: Record<string, unknown> = {}) => ({
  id: "a1", company: "Acme", role: "Roadmap", stage: "new", stageSource: "ai", round: null, roundName: null, notes: null,
  source: "email", lastUpdateAt: daysAgo(1), nextEventAt: null, _count: { emails: 1 }, tags: [], emails: [], ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  m.$transaction.mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops));
  m.application.findMany.mockResolvedValue([]);
  m.application.groupBy.mockResolvedValue([]);
  m.applicationTag.findMany.mockResolvedValue([]);
  m.emailTag.findMany.mockResolvedValue([]);
});

describe("buildBoardWhere", () => {
  it("is empty without filters", () => {
    expect(buildBoardWhere()).toEqual({ base: {}, full: {} });
  });
  it("combines q, tag (manual OR email), hasRound and stage; base excludes only stage", () => {
    const { base, full } = buildBoardWhere({ q: " acme ", tag: "Needs Review", hasRound: true, stage: "scheduled" });
    const and = (base as { AND: unknown[] }).AND;
    expect(and).toHaveLength(3);
    expect(and[0]).toEqual({ OR: [{ company: { contains: "acme" } }, { role: { contains: "acme" } }] });
    expect(and[1]).toEqual({
      OR: [{ tags: { some: { tag: { name: "needs-review" } } } }, { emails: { some: { tags: { some: { tag: { name: "needs-review" } } } } } }],
    });
    expect(and[2]).toEqual({ OR: [{ round: { not: null } }, { roundName: { not: null } }] });
    expect((full as { AND: unknown[] }).AND).toEqual([...and, { stage: "scheduled" }]);
  });
  it("ignores blank q and hasRound=false", () => {
    expect(buildBoardWhere({ q: "  ", hasRound: false }).base).toEqual({});
  });
});

describe("isStale", () => {
  it("is stale only for open stages older than STALE_DAYS", () => {
    expect(isStale("new", daysAgo(STALE_DAYS + 1))).toBe(true);
    expect(isStale("scheduled", daysAgo(STALE_DAYS - 1))).toBe(false);
    expect(isStale("done", daysAgo(100))).toBe(false);
    expect(isStale("dismissed", daysAgo(100))).toBe(false);
  });
});

describe("getBoard", () => {
  it("maps cards, aggregates tags excluding category tags, orders and counts", async () => {
    const latest = { id: "e9", subject: "Hi", category: "important", receivedAt: new Date("2030-01-01"), aiSummary: "sum" };
    m.application.findMany.mockResolvedValue([
      app({ id: "late", stage: "scheduled", nextEventAt: daysAgo(-5), lastUpdateAt: daysAgo(30) }),
      app({ id: "soon", stage: "scheduled", nextEventAt: daysAgo(-1) }),
      app({ id: "none-new", stage: "scheduled", lastUpdateAt: daysAgo(1) }),
      app({ id: "none-old", stage: "scheduled", lastUpdateAt: daysAgo(2) }),
      app({ id: "off", stage: "done" }),
      app({ id: "a1", stage: "new", lastUpdateAt: daysAgo(40), tags: [{ tag: { name: "starred" } }, { tag: { name: "work" } }], emails: [latest], _count: { emails: 3 } }),
    ]);
    m.application.groupBy.mockResolvedValue([{ stage: "new", _count: { _all: 1 } }, { stage: "scheduled", _count: { _all: 4 } }]);
    m.emailTag.findMany
      .mockResolvedValueOnce([
        { tag: { name: "invoice" }, email: { applicationId: "a1" } },
        { tag: { name: "meeting" }, email: { applicationId: "a1" } },
      ]) // tag counts (email)
      .mockResolvedValueOnce([
        { tag: { name: "invoice" }, email: { applicationId: "a1" } },
        { tag: { name: "important" }, email: { applicationId: "a1" } },
        { tag: { name: "promotion" }, email: { applicationId: "a1" } },
        { tag: { name: "update" }, email: { applicationId: "a1" } },
        { tag: { name: "travel" }, email: { applicationId: "a1" } },
        { tag: { name: "invoice" }, email: { applicationId: "a1" } },
      ]);
    m.applicationTag.findMany.mockResolvedValue([
      { applicationId: "a1", tag: { name: "starred" } },
      { applicationId: "a1", tag: { name: "work" } },
    ]);

    const board = await getBoard();

    expect(board.cards.map((c) => c.id)).toEqual(["a1", "soon", "late", "none-new", "none-old", "off"]);
    const a1 = board.cards[0];
    expect(a1).toMatchObject({ emailCount: 3, manualTags: ["starred", "work"], emailTags: ["invoice", "travel"], stale: true, stageSource: "ai", source: "email" });
    expect(a1.latestEmail).toEqual({ id: "e9", subject: "Hi", category: "important", receivedAt: "2030-01-01T00:00:00.000Z", summary: "sum" });
    expect(board.cards[2].stale).toBe(true); // scheduled, 30 days old
    expect(board.cards[1].stale).toBe(false);
    expect(board.cards[5].stale).toBe(false); // done is never stale
    expect(board.counts).toEqual({ new: 1, in_progress: 0, action: 0, scheduled: 4, done: 0, dismissed: 0 });
    expect(board.allTags).toEqual([
      { name: "invoice", count: 1 },
      { name: "starred", count: 1 },
      { name: "work", count: 1 },
    ]);
    expect(typeof board.cards[0].lastUpdateAt).toBe("string");
  });

  it("counts cards per tag (manual or email, once per card), hides category tags and sorts by count desc", async () => {
    m.applicationTag.findMany.mockResolvedValue([
      { applicationId: "a1", tag: { name: "starred" } },
      { applicationId: "a2", tag: { name: "starred" } },
      { applicationId: "a2", tag: { name: "work-item" } },
    ]);
    m.emailTag.findMany.mockResolvedValue([
      { tag: { name: "starred" }, email: { applicationId: "a2" } }, // same card, manual + email: counted once
      { tag: { name: "starred" }, email: { applicationId: "a3" } },
      { tag: { name: "travel" }, email: { applicationId: "a1" } },
      { tag: { name: "travel" }, email: { applicationId: "a1" } }, // two emails, one card
      { tag: { name: "travel" }, email: { applicationId: "a3" } },
      { tag: { name: "receipt" }, email: { applicationId: "a1" } }, // category tag, hidden
    ]);
    expect((await getBoard()).allTags).toEqual([
      { name: "starred", count: 3 },
      { name: "travel", count: 2 },
      { name: "work-item", count: 1 },
    ]);
  });

  it("uses one batched email-tag query and skips it when there are no cards", async () => {
    await getBoard();
    expect(m.emailTag.findMany).toHaveBeenCalledTimes(1); // only the tag-count query
    m.emailTag.findMany.mockClear();
    m.application.findMany.mockResolvedValue([app({ id: "x" }), app({ id: "y" })]);
    await getBoard();
    expect(m.emailTag.findMany).toHaveBeenCalledTimes(2);
    expect(m.emailTag.findMany.mock.calls[1][0].where).toEqual({ email: { applicationId: { in: ["x", "y"] } } });
  });

  it("applies the stage filter to cards but not to counts", async () => {
    await getBoard({ q: "acme", stage: "done" });
    expect(m.application.findMany.mock.calls[0][0].where.AND).toContainEqual({ stage: "done" });
    expect(JSON.stringify(m.application.groupBy.mock.calls[0][0].where)).not.toContain('"stage"');
  });
});

describe("getTimeline", () => {
  it("returns emails newest first as ISO items", async () => {
    m.email.findMany.mockResolvedValue([
      { id: "e1", receivedAt: new Date("2030-01-02"), subject: "S", category: "meeting", round: 2, roundName: "Notice", eventAt: new Date("2030-01-05"), aiSummary: "x", meetingLink: null },
    ]);
    const items = await getTimeline("a1");
    expect(m.email.findMany.mock.calls[0][0]).toMatchObject({ where: { applicationId: "a1" }, orderBy: { receivedAt: "desc" } });
    expect(items[0]).toEqual({
      emailId: "e1", receivedAt: "2030-01-02T00:00:00.000Z", subject: "S", category: "meeting", round: 2, roundName: "Notice",
      eventAt: "2030-01-05T00:00:00.000Z", summary: "x", meetingLink: null,
    });
  });
});

describe("moveCard", () => {
  const latest = (category: string) => ({ id: "e2", category });
  const withEmail = (category: string) => {
    m.email.findFirst.mockResolvedValue(latest(category));
    m.email.findUnique.mockResolvedValue({ category });
    m.email.update.mockResolvedValue({ id: "e2" });
  };

  it("sets the stage with the manual lock", async () => {
    await moveCard("a1", "scheduled");
    const data = m.application.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ stage: "scheduled", stageSource: "manual" });
    expect(data.stageSetAt).toBeInstanceOf(Date);
  });
  it("rejects invalid stages without touching the DB", async () => {
    await expect(moveCard("a1", "nope" as never)).rejects.toThrow(/Invalid stage/);
    expect(m.application.update).not.toHaveBeenCalled();
  });
  it("throws when the card does not exist", async () => {
    m.application.update.mockRejectedValue(Object.assign(new Error("x"), { code: "P2025" }));
    await expect(moveCard("zz", "done")).rejects.toThrow("Application not found");
    expect(m.email.findFirst).not.toHaveBeenCalled();
  });
  it("reclassifies the latest stage-mapped email as manual and swaps the category tag", async () => {
    withEmail("meeting");
    const r = await moveCard("a1", "done");
    expect(r).toEqual({ emailId: "e2", fromCategory: "meeting", toCategory: "receipt" });
    const q = m.email.findFirst.mock.calls[0][0];
    expect(q.where.applicationId).toBe("a1");
    expect(q.where.category.in).toEqual(["important", "update", "action_needed", "meeting", "receipt", "spam"]);
    expect(q.orderBy).toEqual({ receivedAt: "desc" });
    const upd = m.email.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: "e2" });
    expect(upd.data).toMatchObject({ category: "receipt", classifiedBy: "manual" });
    expect(upd.data.classifiedAt).toBeInstanceOf(Date);
    expect(tags.removeTags).toHaveBeenCalledWith("e2", ["meeting"]);
    expect(tags.applyTags).toHaveBeenCalledWith("e2", ["receipt"], "manual");
  });
  it("maps dismissed to the spam category and tag", async () => {
    withEmail("important");
    expect((await moveCard("a1", "dismissed")).toCategory).toBe("spam");
    expect(tags.applyTags).toHaveBeenCalledWith("e2", ["spam"], "manual");
  });
  it("maps in_progress to the update category and tag", async () => {
    withEmail("important");
    expect(await moveCard("a1", "in_progress")).toEqual({ emailId: "e2", fromCategory: "important", toCategory: "update" });
    expect(tags.applyTags).toHaveBeenCalledWith("e2", ["update"], "manual");
  });
  it("reclassifies an update email when its card is moved to scheduled", async () => {
    withEmail("update");
    expect((await moveCard("a1", "scheduled")).toCategory).toBe("meeting");
  });
  it("leaves an update email alone when moved to in_progress", async () => {
    withEmail("update");
    expect(await moveCard("a1", "in_progress")).toEqual({ emailId: null, fromCategory: null, toCategory: null });
    expect(m.email.update).not.toHaveBeenCalled();
  });
  it("leaves emails alone when the category is already right", async () => {
    withEmail("action_needed");
    expect(await moveCard("a1", "action")).toEqual({ emailId: null, fromCategory: null, toCategory: null });
    expect(m.email.update).not.toHaveBeenCalled();
    expect(tags.applyTags).not.toHaveBeenCalled();
  });
  it("only changes the stage on a manual card with no stage-mapped emails", async () => {
    m.email.findFirst.mockResolvedValue(null);
    expect(await moveCard("a1", "done")).toEqual({ emailId: null, fromCategory: null, toCategory: null });
    expect(m.application.update).toHaveBeenCalledTimes(1);
    expect(m.email.update).not.toHaveBeenCalled();
    expect(tags.applyTags).not.toHaveBeenCalled();
  });
  it("never re-runs upsert or recompute, so the manual stage stands", async () => {
    withEmail("important");
    await moveCard("a1", "done");
    expect(upsert).not.toHaveBeenCalled();
    expect(recompute).not.toHaveBeenCalled();
    expect(m.application.update).toHaveBeenCalledTimes(1);
  });
});

describe("createCard", () => {
  it("creates a manual card with defaults", async () => {
    m.application.findUnique.mockResolvedValue(null);
    m.application.create.mockResolvedValue({ id: "new" });
    expect(await createCard({ company: "  acme  corp" })).toBe("new");
    expect(m.application.create.mock.calls[0][0].data).toMatchObject({
      company: "Acme Corp", role: "", stage: "new", stageSource: "manual", source: "manual", notes: null,
    });
    expect(m.application.create.mock.calls[0][0].data.lastUpdateAt).toBeInstanceOf(Date);
  });
  it("returns the existing id when (company, role) exists", async () => {
    m.application.findUnique.mockResolvedValue({ id: "old" });
    expect(await createCard({ company: "Acme", role: "roadmap" })).toBe("old");
    expect(m.application.findUnique.mock.calls[0][0].where).toEqual({ company_role: { company: "Acme", role: "Roadmap" } });
    expect(m.application.create).not.toHaveBeenCalled();
  });
  it("falls back to the existing card on a concurrent create", async () => {
    m.application.findUnique.mockResolvedValue(null);
    m.application.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    m.application.findUniqueOrThrow.mockResolvedValue({ id: "raced" });
    expect(await createCard({ company: "Acme" })).toBe("raced");
  });
  it("validates input", async () => {
    await expect(createCard({ company: "   " })).rejects.toThrow();
    await expect(createCard({ company: "x".repeat(121) })).rejects.toThrow();
    await expect(createCard({ company: "A", stage: "bogus" as never })).rejects.toThrow();
  });
});

describe("updateCard", () => {
  const card = { id: "a1", company: "Acme", role: "Roadmap", notes: "mine" };
  it("validates the patch", async () => {
    await expect(updateCard("a1", { company: "" })).rejects.toThrow();
    await expect(updateCard("a1", { round: 21 })).rejects.toThrow();
    await expect(updateCard("a1", { round: 1.5 })).rejects.toThrow();
    await expect(updateCard("a1", { roundName: "x".repeat(61) })).rejects.toThrow();
    await expect(updateCard("a1", { notes: "x".repeat(2001) })).rejects.toThrow();
    await expect(updateCard("a1", { bogus: 1 } as never)).rejects.toThrow();
    expect(m.application.update).not.toHaveBeenCalled();
  });
  it("throws for a missing card", async () => {
    m.application.findUnique.mockResolvedValue(null);
    await expect(updateCard("zz", { notes: "n" })).rejects.toThrow("Application not found");
  });
  it("sets round fields directly and normalizes empty strings to null", async () => {
    m.application.findUnique.mockResolvedValueOnce(card);
    await updateCard("a1", { round: 3, roundName: "  ", notes: null });
    expect(m.application.update).toHaveBeenCalledWith({ where: { id: "a1" }, data: { round: 3, roundName: null, notes: null } });
  });
  it("renames without merging when there is no collision", async () => {
    m.application.findUnique.mockResolvedValueOnce(card).mockResolvedValueOnce(null);
    await updateCard("a1", { company: "globex", role: "" });
    expect(m.application.update).toHaveBeenCalledWith({ where: { id: "a1" }, data: { company: "Globex", role: "" } });
    expect(m.$transaction).not.toHaveBeenCalled();
  });
  it("merges into the colliding card: moves emails and missing tags, deletes this card, recomputes", async () => {
    m.application.findUnique.mockResolvedValueOnce(card).mockResolvedValueOnce({ id: "t1", notes: null });
    m.applicationTag.findMany.mockResolvedValueOnce([{ tagId: "x" }, { tagId: "y" }]).mockResolvedValueOnce([{ tagId: "y" }]);
    await updateCard("a1", { company: "Globex", round: 2 });
    expect(m.application.findUnique.mock.calls[1][0].where).toEqual({ company_role: { company: "Globex", role: "Roadmap" } });
    expect(m.email.updateMany).toHaveBeenCalledWith({ where: { applicationId: "a1" }, data: { applicationId: "t1" } });
    expect(m.applicationTag.createMany).toHaveBeenCalledWith({ data: [{ applicationId: "t1", tagId: "x" }] });
    expect(m.application.update).toHaveBeenCalledWith({ where: { id: "t1" }, data: { notes: "mine" } });
    expect(m.application.delete).toHaveBeenCalledWith({ where: { id: "a1" } });
    expect(recompute).toHaveBeenCalledWith("t1");
    expect(m.application.updateMany).toHaveBeenCalledWith({ where: { id: "t1" }, data: { round: 2 } });
  });
  it("does not treat a rename that resolves to itself as a collision", async () => {
    m.application.findUnique.mockResolvedValueOnce(card).mockResolvedValueOnce({ id: "a1" });
    await updateCard("a1", { company: "globex" });
    expect(m.$transaction).not.toHaveBeenCalled();
    expect(m.application.update).toHaveBeenCalled();
  });
});

describe("setCardTags", () => {
  beforeEach(() => {
    m.application.findUnique.mockResolvedValue({ id: "a1" });
    m.tag.upsert.mockImplementation(async ({ where }: { where: { name: string } }) => ({ id: `t-${where.name}` }));
  });
  it("normalizes, upserts tags and links/unlinks them", async () => {
    await setCardTags("a1", ["Dream Co", "dream-co", "  "], ["Old Tag"]);
    expect(m.applicationTag.deleteMany).toHaveBeenCalledWith({ where: { applicationId: "a1", tag: { name: { in: ["old-tag"] } } } });
    expect(m.tag.upsert).toHaveBeenCalledTimes(1);
    expect(m.applicationTag.create).toHaveBeenCalledWith({ data: { applicationId: "a1", tagId: "t-dream-co" } });
  });
  it("tolerates duplicate links and a tag created concurrently", async () => {
    m.tag.upsert.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002" }));
    m.tag.findUniqueOrThrow.mockResolvedValue({ id: "t-x" });
    m.applicationTag.create.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002" }));
    await expect(setCardTags("a1", ["x"], [])).resolves.toBeUndefined();
  });
  it("rethrows other errors and lets add win over remove", async () => {
    m.applicationTag.create.mockRejectedValueOnce(new Error("boom"));
    await expect(setCardTags("a1", ["x"], ["x"])).rejects.toThrow("boom");
    expect(m.applicationTag.deleteMany).not.toHaveBeenCalled();
  });
  it("throws for a missing card", async () => {
    m.application.findUnique.mockResolvedValue(null);
    await expect(setCardTags("zz", ["x"], [])).rejects.toThrow("Application not found");
  });
});

describe("deleteCard", () => {
  it("unlinks emails and deletes the card with its tags", async () => {
    m.application.findUnique.mockResolvedValue({ id: "a1" });
    await deleteCard("a1");
    expect(m.email.updateMany).toHaveBeenCalledWith({ where: { applicationId: "a1" }, data: { applicationId: null } });
    expect(m.applicationTag.deleteMany).toHaveBeenCalledWith({ where: { applicationId: "a1" } });
    expect(m.application.delete).toHaveBeenCalledWith({ where: { id: "a1" } });
  });
  it("throws when missing", async () => {
    m.application.findUnique.mockResolvedValue(null);
    await expect(deleteCard("zz")).rejects.toThrow("Application not found");
  });
});
