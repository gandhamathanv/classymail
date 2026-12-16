import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ email: { findUnique: vi.fn(), update: vi.fn() } }));
const tags = vi.hoisted(() => ({ applyTags: vi.fn(), removeTags: vi.fn() }));
vi.mock("../db", () => ({ db: m }));
vi.mock("../tags", () => tags);

import { categoryTag, setEmailCategory } from "./manual";

const row = { id: "e1", category: "receipt", company: "Acme", role: "Roadmap", receivedAt: new Date(), applicationId: "a1" };

beforeEach(() => {
  vi.resetAllMocks();
  m.email.update.mockResolvedValue(row);
});

describe("categoryTag", () => {
  it("replaces underscores with hyphens", () => expect(categoryTag("action_needed")).toBe("action-needed"));
});

describe("setEmailCategory", () => {
  it("marks the email manually classified and swaps the old category tag for the new one", async () => {
    m.email.findUnique.mockResolvedValue({ category: "meeting" });
    const r = await setEmailCategory("e1", "receipt", { source: "manual" });
    const upd = m.email.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: "e1" });
    expect(upd.data).toMatchObject({ category: "receipt", classifiedBy: "manual", status: "classified" });
    expect(upd.data.classifiedAt).toBeInstanceOf(Date);
    expect(tags.removeTags).toHaveBeenCalledWith("e1", ["meeting"]);
    expect(tags.applyTags).toHaveBeenCalledWith("e1", ["receipt"], "manual");
    expect(r).toEqual({ from: "meeting", email: row });
  });
  it("does not remove a tag when the category is unchanged or was unset", async () => {
    m.email.findUnique.mockResolvedValue({ category: "receipt" });
    await setEmailCategory("e1", "receipt");
    m.email.findUnique.mockResolvedValue({ category: null });
    await setEmailCategory("e1", "receipt");
    expect(tags.removeTags).not.toHaveBeenCalled();
    expect(tags.applyTags).toHaveBeenCalledTimes(2);
  });
  it("throws for a missing email without writing", async () => {
    m.email.findUnique.mockResolvedValue(null);
    await expect(setEmailCategory("zz", "receipt")).rejects.toThrow("Email not found");
    expect(m.email.update).not.toHaveBeenCalled();
  });
});
