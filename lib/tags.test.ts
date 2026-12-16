import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  tag: { upsert: vi.fn(), findUniqueOrThrow: vi.fn() },
  emailTag: { findUnique: vi.fn(), create: vi.fn() },
  dispatch: vi.fn(),
}));
vi.mock("./db", () => ({ db: { tag: m.tag, emailTag: m.emailTag } }));
vi.mock("./webhooks/dispatch", () => ({ dispatchTagEvent: m.dispatch }));

import { applyTags, drainWebhooks } from "./tags";

const p2002 = () => Object.assign(new Error("unique"), { code: "P2002" });

beforeEach(() => {
  vi.resetAllMocks();
  m.tag.upsert.mockResolvedValue({ id: "t1" });
  m.emailTag.findUnique.mockResolvedValue(null);
  m.emailTag.create.mockResolvedValue({});
  m.dispatch.mockResolvedValue(undefined);
});

describe("applyTags", () => {
  it("applies new tags and dispatches webhooks", async () => {
    expect(await applyTags("e1", ["Meeting"], "ai")).toEqual(["meeting"]);
    expect(m.dispatch).toHaveBeenCalledWith("e1", ["meeting"]);
  });
  it("treats a P2002 on EmailTag create as already applied", async () => {
    m.emailTag.create.mockRejectedValue(p2002());
    expect(await applyTags("e1", ["receipt"], "ai")).toEqual([]);
    expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("rethrows other EmailTag errors", async () => {
    m.emailTag.create.mockRejectedValue(new Error("boom"));
    await expect(applyTags("e1", ["receipt"], "ai")).rejects.toThrow("boom");
  });
  it("falls back to a lookup when the tag upsert races", async () => {
    m.tag.upsert.mockRejectedValue(p2002());
    m.tag.findUniqueOrThrow.mockResolvedValue({ id: "t9" });
    expect(await applyTags("e1", ["receipt"], "ai")).toEqual(["receipt"]);
    expect(m.emailTag.create).toHaveBeenCalledWith({ data: { emailId: "e1", tagId: "t9", source: "ai" } });
  });
});

describe("drainWebhooks", () => {
  it("waits for pending dispatches", async () => {
    let done = false;
    m.dispatch.mockImplementation(() => new Promise<void>((r) => setTimeout(() => { done = true; r(); }, 20)));
    await applyTags("e1", ["receipt"], "ai");
    await drainWebhooks();
    expect(done).toBe(true);
  });
  it("gives up after the timeout", async () => {
    m.dispatch.mockImplementation(() => new Promise<void>((r) => setTimeout(r, 300)));
    await applyTags("e1", ["receipt"], "ai");
    const t = Date.now();
    await drainWebhooks(30);
    expect(Date.now() - t).toBeLessThan(250);
    await drainWebhooks();
  });
});
