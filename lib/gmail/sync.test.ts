import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {
    account: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
    email: { findMany: vi.fn(), upsert: vi.fn() },
  },
  getGmail: vi.fn(),
}));

vi.mock("../db", () => ({ db: mocks.db }));
vi.mock("../env", () => ({ env: { INITIAL_SYNC_DAYS: 14, GMAIL_UNITS_PER_SEC: 1000 } }));
vi.mock("./client", () => ({ getGmail: mocks.getGmail }));

import { backfillInbox, chooseSyncPath, fallbackWindowDays, syncInbox } from "./sync";

describe("chooseSyncPath", () => {
  it("does the initial import for a fresh account", () => {
    expect(chooseSyncPath({ historyId: null, lastSyncedAt: null })).toBe("initial");
  });
  it("does the initial import when a watch set historyId before the first sync", () => {
    expect(chooseSyncPath({ historyId: "123", lastSyncedAt: null })).toBe("initial");
  });
  it("goes incremental after a completed sync", () => {
    expect(chooseSyncPath({ historyId: "123", lastSyncedAt: new Date() })).toBe("incremental");
  });
  it("falls back to initial when synced but cursor is missing", () => {
    expect(chooseSyncPath({ historyId: null, lastSyncedAt: new Date() })).toBe("initial");
  });
});

describe("fallbackWindowDays", () => {
  const now = new Date("2026-06-30T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const DAY = 86_400_000;
  it("clamps to a minimum of 2 days", () => {
    expect(fallbackWindowDays(ago(1000), now)).toBe(2);
    expect(fallbackWindowDays(now, now)).toBe(2);
  });
  it("rounds elapsed days up and adds one", () => {
    expect(fallbackWindowDays(ago(3 * DAY), now)).toBe(4);
    expect(fallbackWindowDays(ago(3 * DAY + 1), now)).toBe(5);
  });
  it("clamps to a maximum of 30 days", () => {
    expect(fallbackWindowDays(ago(90 * DAY), now)).toBe(30);
  });
  it("uses the maximum when never synced", () => {
    expect(fallbackWindowDays(null, now)).toBe(30);
  });
});

describe("syncInbox incremental persistence", () => {
  const message = (id: string) => ({
    id,
    threadId: `t${id}`,
    snippet: "s",
    labelIds: ["INBOX"],
    internalDate: "1700000000000",
    payload: { headers: [{ name: "From", value: "a@b.com" }, { name: "Subject", value: id }] },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.account.findUniqueOrThrow.mockResolvedValue({ id: "acc", historyId: null, lastSyncedAt: null });
    mocks.db.email.findMany.mockResolvedValue([]);
    mocks.db.email.upsert.mockImplementation(async ({ create }: { create: { gmailId: string } }) => ({ id: `row-${create.gmailId}` }));
  });

  function fakeGmail(get: (id: string) => Promise<{ data: unknown }>) {
    return {
      users: {
        getProfile: vi.fn().mockResolvedValue({ data: { historyId: "900" } }),
        messages: {
          list: vi.fn().mockResolvedValue({ data: { messages: ["m1", "m2", "m3", "m4"].map((id) => ({ id })) } }),
          get: vi.fn(({ id }: { id: string }) => get(id)),
        },
      },
    };
  }

  it("keeps already-fetched messages and does not advance the cursor when a later fetch fails", async () => {
    let calls = 0;
    const gmail = fakeGmail(async (id) => {
      if (++calls === 3) throw Object.assign(new Error("Bad Request"), { code: 400, response: { status: 400, data: {} } });
      return { data: message(id) };
    });
    mocks.getGmail.mockResolvedValue({ gmail, email: "me@x.com" });

    await expect(syncInbox()).rejects.toThrow("Bad Request");

    expect(mocks.db.email.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.db.email.upsert.mock.calls.map((c) => c[0].create.gmailId).sort()).toEqual(["m1", "m2"]);
    expect(mocks.db.account.update).not.toHaveBeenCalled();
    expect(gmail.users.messages.get).toHaveBeenCalledTimes(3); // m4 never started after the failure
  });

  it("advances the cursor and reports results when every fetch succeeds", async () => {
    const gmail = fakeGmail(async (id) => ({ data: id === "m2" ? { ...message(id), labelIds: ["SPAM"] } : message(id) }));
    mocks.getGmail.mockResolvedValue({ gmail, email: "me@x.com" });

    const r = await syncInbox();

    expect(r.fetched).toBe(4);
    expect(r.newEmailIds).toEqual(["row-m1", "row-m3", "row-m4"]);
    expect(mocks.db.account.update).toHaveBeenCalledTimes(1);
  });

  it("backfill imports only unknown messages for the requested window and never moves the cursor", async () => {
    const gmail = fakeGmail(async (id) => ({ data: message(id) }));
    mocks.getGmail.mockResolvedValue({ gmail, email: "me@x.com" });
    mocks.db.email.findMany.mockResolvedValue([{ gmailId: "m1" }, { gmailId: "m3" }]);

    const r = await backfillInbox(90);

    expect(gmail.users.messages.list.mock.calls[0][0].q).toContain("newer_than:90d");
    expect(r.listed).toBe(4);
    expect(r.newEmailIds).toEqual(["row-m2", "row-m4"]);
    expect(gmail.users.messages.get).toHaveBeenCalledTimes(2);
    expect(mocks.db.account.update).not.toHaveBeenCalled();
  });

  it("backfill clamps the window to 1..365 days", async () => {
    const gmail = fakeGmail(async (id) => ({ data: message(id) }));
    mocks.getGmail.mockResolvedValue({ gmail, email: "me@x.com" });
    await backfillInbox(10_000);
    expect(gmail.users.messages.list.mock.calls[0][0].q).toContain("newer_than:365d");
  });
});
