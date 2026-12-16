import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  email: { findMany: vi.fn(), update: vi.fn(), aggregate: vi.fn() },
  application: { update: vi.fn(), delete: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
}));
vi.mock("../db", () => ({ db: m }));

import { decideRound, decideStage, nextStage, normalizeName, recomputeApplication, upsertApplication } from "./upsert";

describe("nextStage", () => {
  it("starts from the incoming stage", () => expect(nextStage(null, "new")).toBe("new"));
  it("advances only to a higher rank", () => {
    expect(nextStage("new", "action")).toBe("action");
    expect(nextStage("new", "in_progress")).toBe("in_progress");
    expect(nextStage("in_progress", "action")).toBe("action");
    expect(nextStage("scheduled", "in_progress")).toBe("scheduled");
    expect(nextStage("scheduled", "new")).toBe("scheduled");
    expect(nextStage("scheduled", "scheduled")).toBe("scheduled");
    expect(nextStage("action", "done")).toBe("done");
    expect(nextStage("scheduled", "dismissed")).toBe("dismissed");
  });
  it("replaces a terminal stage only with a later-dated email", () => {
    expect(nextStage("done", "dismissed", true)).toBe("dismissed");
    expect(nextStage("done", "dismissed", false)).toBe("done");
    expect(nextStage("dismissed", "done", false)).toBe("dismissed");
  });
  it("lets an older email advance a non-terminal stage by rank, but never lower it", () => {
    expect(nextStage("new", "action", false)).toBe("action");
    expect(nextStage("scheduled", "done", false)).toBe("done");
    expect(nextStage("scheduled", "new", false)).toBe("scheduled");
    expect(nextStage(null, "new", false)).toBe("new");
  });
  it("never lets an older email change a terminal stage", () => {
    expect(nextStage("done", "dismissed", false)).toBe("done");
    expect(nextStage("dismissed", "done", false)).toBe("dismissed");
    expect(nextStage("dismissed", "scheduled", false)).toBe("dismissed");
  });
  it("never moves a terminal stage backwards", () => {
    expect(nextStage("dismissed", "scheduled", true)).toBe("dismissed");
    expect(nextStage("done", "new", true)).toBe("done");
  });
});

describe("recomputeApplication", () => {
  const future = new Date(Date.now() + 86_400_000);
  const later = new Date(Date.now() + 2 * 86_400_000);
  beforeEach(() => {
    vi.clearAllMocks();
    m.application.findUnique.mockResolvedValue({ stageSource: "ai", source: "email" });
  });

  it("does nothing when the application is gone", async () => {
    m.application.findUnique.mockResolvedValue(null);
    await recomputeApplication("a1");
    expect(m.email.findMany).not.toHaveBeenCalled();
  });
  it("deletes the application when no emails remain", async () => {
    m.email.findMany.mockResolvedValue([]);
    await recomputeApplication("a1");
    expect(m.application.delete).toHaveBeenCalledWith({ where: { id: "a1" } });
    expect(m.application.update).not.toHaveBeenCalled();
  });
  it("deletes it when no remaining email maps to a stage", async () => {
    m.email.findMany.mockResolvedValue([{ category: "other", receivedAt: new Date(1), eventAt: null, round: null, roundName: null }]);
    await recomputeApplication("a1");
    expect(m.application.delete).toHaveBeenCalled();
  });
  it("uses the max stage rank, newest lastUpdateAt and earliest future event", async () => {
    m.email.findMany.mockResolvedValue([
      { category: "important", receivedAt: new Date("2030-01-01"), eventAt: null, round: null, roundName: null },
      { category: "meeting", receivedAt: new Date("2030-01-02"), eventAt: later, round: null, roundName: null },
      { category: "action_needed", receivedAt: new Date("2030-01-03"), eventAt: future, round: null, roundName: null },
      { category: "action_needed", receivedAt: new Date("2030-01-04"), eventAt: new Date(1), round: null, roundName: null },
    ]);
    await recomputeApplication("a1");
    expect(m.application.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { stage: "scheduled", lastUpdateAt: new Date("2030-01-04"), nextEventAt: future, round: null, roundName: null },
    });
  });
  it("lets the newer terminal email win a rank tie and clears nextEventAt when none is upcoming", async () => {
    m.email.findMany.mockResolvedValue([
      { category: "receipt", receivedAt: new Date("2030-01-01"), eventAt: null, round: null, roundName: null },
      { category: "spam", receivedAt: new Date("2030-01-02"), eventAt: null, round: null, roundName: null },
    ]);
    await recomputeApplication("a1");
    expect(m.application.update.mock.calls[0][0].data).toMatchObject({ stage: "dismissed", nextEventAt: null });
  });
});

describe("normalizeName", () => {
  it("trims, collapses spaces and title-cases", () => {
    expect(normalizeName("  acme   corp ")).toBe("Acme Corp");
    expect(normalizeName("ACCENTURE SOLUTIONS")).toBe("Accenture Solutions");
    expect(normalizeName("TCS")).toBe("TCS");
    expect(normalizeName("McKinsey")).toBe("McKinsey");
    expect(normalizeName(null)).toBe("");
    expect(normalizeName("   ")).toBe("");
  });
});

describe("recomputeApplication with manual stages and rounds", () => {
  beforeEach(() => vi.clearAllMocks());
  const row = (category: string, day: number, round: number | null = null, roundName: string | null = null) => ({
    category,
    receivedAt: new Date(`2030-01-0${day}`),
    eventAt: null,
    round,
    roundName,
  });

  it("does not override a manual stage", async () => {
    m.application.findUnique.mockResolvedValue({ stageSource: "manual", source: "email" });
    m.email.findMany.mockResolvedValue([row("receipt", 1)]);
    await recomputeApplication("a1");
    expect(m.application.update.mock.calls[0][0].data).not.toHaveProperty("stage");
  });
  it("keeps a manual card that has no stage-mapped emails and leaves lastUpdateAt alone", async () => {
    m.application.findUnique.mockResolvedValue({ stageSource: "manual", source: "manual" });
    m.email.findMany.mockResolvedValue([]);
    await recomputeApplication("a1");
    expect(m.application.delete).not.toHaveBeenCalled();
    const data = m.application.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("lastUpdateAt");
    expect(data).not.toHaveProperty("round");
  });
  it("takes the round from the newest email that has one", async () => {
    m.application.findUnique.mockResolvedValue({ stageSource: "ai", source: "email" });
    m.email.findMany.mockResolvedValue([row("meeting", 1, 1, "Reminder 1"), row("meeting", 3, null, "Second Notice"), row("update", 4)]);
    await recomputeApplication("a1");
    expect(m.application.update.mock.calls[0][0].data).toMatchObject({ round: null, roundName: "Second Notice" });
  });
  it("clears the round of an AI card when no email has one, but keeps a manual one", async () => {
    m.application.findUnique.mockResolvedValue({ stageSource: "ai", source: "email" });
    m.email.findMany.mockResolvedValue([row("important", 1)]);
    await recomputeApplication("a1");
    expect(m.application.update.mock.calls[0][0].data).toMatchObject({ round: null, roundName: null });
    m.application.update.mockClear();
    m.application.findUnique.mockResolvedValue({ stageSource: "manual", source: "email" });
    await recomputeApplication("a1");
    expect(m.application.update.mock.calls[0][0].data).not.toHaveProperty("round");
  });
});

describe("decideStage", () => {
  const base = { stageSetAt: new Date("2030-01-10"), incomingReceivedAt: new Date("2030-01-15"), incomingIsNewer: true } as const;
  it("applies the plain rules to AI-owned stages", () => {
    expect(decideStage({ ...base, current: "new", currentSource: "ai", incoming: "scheduled" })).toEqual({ stage: "scheduled", stageSource: "ai", changed: true });
    expect(decideStage({ ...base, current: "scheduled", currentSource: "ai", incoming: "new" })).toMatchObject({ stage: "scheduled", changed: false });
    expect(decideStage({ ...base, current: null, currentSource: "ai", incoming: "new" })).toMatchObject({ stage: "new", changed: true });
  });
  it("lets a newer, higher-ranked email override a manual stage and hands ownership back to the AI", () => {
    expect(decideStage({ ...base, current: "new", currentSource: "manual", incoming: "scheduled" })).toEqual({ stage: "scheduled", stageSource: "ai", changed: true });
  });
  it("blocks lower or equal rank emails on a manual stage", () => {
    expect(decideStage({ ...base, current: "scheduled", currentSource: "manual", incoming: "action" })).toEqual({ stage: "scheduled", stageSource: "manual", changed: false });
    expect(decideStage({ ...base, current: "scheduled", currentSource: "manual", incoming: "scheduled" })).toMatchObject({ stageSource: "manual", changed: false });
  });
  it("blocks emails not newer than the manual move, even when higher ranked", () => {
    const old = { ...base, incomingReceivedAt: new Date("2030-01-10") };
    expect(decideStage({ ...old, current: "new", currentSource: "manual", incoming: "done" })).toMatchObject({ stage: "new", stageSource: "manual", changed: false });
    expect(decideStage({ ...base, incomingReceivedAt: new Date("2030-01-05"), current: "new", currentSource: "manual", incoming: "done" }).changed).toBe(false);
  });
  it("still honours terminal rules on a manual stage", () => {
    expect(decideStage({ ...base, current: "done", currentSource: "manual", incoming: "dismissed" })).toMatchObject({ stage: "done", changed: false });
    expect(decideStage({ ...base, current: "dismissed", currentSource: "manual", incoming: "done" }).changed).toBe(false);
    expect(decideStage({ ...base, current: "dismissed", currentSource: "manual", incoming: "scheduled" }).changed).toBe(false);
    expect(decideStage({ ...base, current: "scheduled", currentSource: "manual", incoming: "dismissed" })).toMatchObject({ stage: "dismissed", stageSource: "ai", changed: true });
  });
});

describe("decideRound", () => {
  it("sets the round from a newer-or-equal email", () => {
    expect(decideRound({ round: 2, roundName: "Reminder 2" }, true, "scheduled")).toEqual({ round: 2, roundName: "Reminder 2" });
    expect(decideRound({ round: null, roundName: "Final Notice" }, true, "scheduled")).toEqual({ round: null, roundName: "Final Notice" });
  });
  it("never lets an older email overwrite the round", () => {
    expect(decideRound({ round: 1, roundName: "Survey" }, false, "action")).toBeNull();
  });
  it("leaves the round alone when the email has none", () => {
    expect(decideRound({ round: null, roundName: null }, true, "scheduled")).toBeNull();
    expect(decideRound({}, true, "scheduled")).toBeNull();
  });
  it("keeps the round as history for done and dismissed", () => {
    expect(decideRound({ round: 3, roundName: "Second Notice" }, true, "done")).toBeNull();
    expect(decideRound({ round: 3, roundName: "Second Notice" }, true, "dismissed")).toBeNull();
  });
});

describe("upsertApplication", () => {
  const email = (over: object = {}) => ({ id: "e1", category: "meeting", company: "acme", role: "roadmap", receivedAt: new Date("2030-02-01"), round: 2, roundName: "Reminder 2", ...over });
  beforeEach(() => {
    vi.clearAllMocks();
    m.application.upsert.mockResolvedValue({ id: "app1" });
    m.email.aggregate.mockResolvedValue({ _min: { eventAt: null } });
  });

  it("creates with stage, round and AI ownership", async () => {
    m.application.findUnique.mockResolvedValue(null);
    expect(await upsertApplication(email())).toBe("app1");
    const arg = m.application.upsert.mock.calls[0][0];
    expect(arg.create).toMatchObject({ company: "Acme", role: "Roadmap", stage: "scheduled", stageSource: "ai", round: 2, roundName: "Reminder 2" });
  });
  it("keeps a manual stage against an older higher-ranked email but still advances lastUpdateAt only forward", async () => {
    m.application.findUnique.mockResolvedValue({
      stage: "new", stageSource: "manual", stageSetAt: new Date("2030-03-01"), lastUpdateAt: new Date("2030-03-01"),
    });
    await upsertApplication(email({ category: "receipt", round: null, roundName: null }));
    const update = m.application.upsert.mock.calls[0][0].update;
    expect(update).not.toHaveProperty("stage");
    expect(update).not.toHaveProperty("stageSource");
    expect(update.lastUpdateAt).toEqual(new Date("2030-03-01"));
  });
  it("lets a newer higher-ranked email take over a manual stage", async () => {
    m.application.findUnique.mockResolvedValue({
      stage: "new", stageSource: "manual", stageSetAt: new Date("2030-01-01"), lastUpdateAt: new Date("2030-01-01"),
    });
    await upsertApplication(email());
    expect(m.application.upsert.mock.calls[0][0].update).toMatchObject({ stage: "scheduled", stageSource: "ai", round: 2 });
  });
  it("does not overwrite a newer round with an older email and keeps rounds on terminal stages", async () => {
    m.application.findUnique.mockResolvedValue({
      stage: "scheduled", stageSource: "ai", stageSetAt: new Date(0), lastUpdateAt: new Date("2030-05-01"),
    });
    await upsertApplication(email());
    expect(m.application.upsert.mock.calls[0][0].update).not.toHaveProperty("round");
    m.application.upsert.mockClear();
    await upsertApplication(email({ category: "spam", receivedAt: new Date("2030-06-01") }));
    const update = m.application.upsert.mock.calls[0][0].update;
    expect(update.stage).toBe("dismissed");
    expect(update).not.toHaveProperty("round");
  });
});
