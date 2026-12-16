import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  email: { findUnique: vi.fn() },
  webhook: { findMany: vi.fn() },
  webhookDelivery: { create: vi.fn() },
}));
vi.mock("../db", () => ({ db }));
vi.mock("./url-guard", () => ({ assertSafeWebhookUrl: vi.fn(async (u: string) => new URL(u)), pinnedLookup: vi.fn() }));

import { deliverOnce, dispatchTagEvent, matchesFilter } from "./dispatch";
import { signPayload } from "./verify";

const email = {
  id: "e1", gmailId: "g1", subject: "Team sync", fromAddress: "alice@x.com", fromName: "Alice",
  company: "X", role: "Roadmap", category: "meeting", sentiment: "positive",
  eventAt: new Date("2030-01-01T00:00:00Z"), deadline: null, meetingLink: null, aiSummary: "sum",
  receivedAt: new Date("2029-12-01T00:00:00Z"),
  tags: [{ tag: { name: "meeting" } }],
};
const hook = (id: string, filter: string) => ({ id, url: `https://${id}.example/hook`, secret: `secret-${id}`, filter, active: true });

const res = (status: number) => new Response(null, { status });
const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  db.email.findUnique.mockReset().mockResolvedValue(email);
  db.webhook.findMany.mockReset();
  db.webhookDelivery.create.mockReset().mockResolvedValue({});
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("matchesFilter", () => {
  it("handles wildcard, lists and _ / - normalization", () => {
    expect(matchesFilter("*", ["anything"])).toBe(true);
    expect(matchesFilter("receipt, spam", ["receipt"])).toBe(true);
    expect(matchesFilter("action_needed", ["action-needed"])).toBe(true);
    expect(matchesFilter("Action-Needed", ["action_needed"])).toBe(true);
    expect(matchesFilter("receipt", ["spam"])).toBe(false);
    expect(matchesFilter("", ["receipt"])).toBe(false);
  });
});

describe("deliverOnce", () => {
  it("sends signed headers and a verifiable signature", async () => {
    fetchMock.mockResolvedValue(res(200));
    const r = await deliverOnce(hook("a", "*"), "email.tagged", { hello: "world" });
    expect(r).toMatchObject({ status: "success", responseCode: 200, attempts: 1, error: null });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://a.example/hook");
    expect(init.redirect).toBe("manual");
    const h = init.headers as Record<string, string>;
    expect(h["Content-Type"]).toBe("application/json");
    expect(h["User-Agent"]).toBe("ClassyMail-Webhook/1");
    expect(h["X-ClassyMail-Event"]).toBe("email.tagged");
    expect(h["X-ClassyMail-Delivery"]).toBe(r.deliveryId);
    expect(h["X-ClassyMail-Signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(h["X-ClassyMail-Signature"]).toBe(signPayload("secret-a", h["X-ClassyMail-Timestamp"], init.body));
  });

  it("retries 500s with backoff then succeeds", async () => {
    fetchMock.mockResolvedValueOnce(res(500)).mockResolvedValueOnce(res(503)).mockResolvedValueOnce(res(200));
    const p = deliverOnce(hook("a", "*"), "e", {});
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toMatchObject({ status: "success", attempts: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up after 3 attempts on persistent 5xx and network errors", async () => {
    fetchMock.mockRejectedValue(new Error("x".repeat(900)));
    const p = deliverOnce(hook("a", "*"), "e", {});
    await vi.advanceTimersByTimeAsync(2500);
    const r = await p;
    expect(r.status).toBe("failed");
    expect(r.attempts).toBe(3);
    expect(r.error).toHaveLength(500);
  });

  it("treats a wrapped SSRF guard rejection (fetch failed, cause UnsafeWebhookUrlError) as final", async () => {
    const cause = Object.assign(new Error("Blocked address 10.0.0.1"), { name: "UnsafeWebhookUrlError" });
    fetchMock.mockRejectedValue(new TypeError("fetch failed", { cause }));
    expect(await deliverOnce(hook("a", "*"), "e", {})).toMatchObject({ status: "failed", attempts: 1, error: "Blocked address 10.0.0.1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry 400 or redirects", async () => {
    fetchMock.mockResolvedValue(res(400));
    expect(await deliverOnce(hook("a", "*"), "e", {})).toMatchObject({ status: "failed", responseCode: 400, attempts: 1 });
    fetchMock.mockClear().mockResolvedValue(res(302));
    expect(await deliverOnce(hook("a", "*"), "e", {})).toMatchObject({ status: "failed", responseCode: 302, attempts: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("dispatchTagEvent", () => {
  it("delivers only to matching active webhooks and records one row each", async () => {
    db.webhook.findMany.mockResolvedValue([hook("all", "*"), hook("match", "meeting"), hook("nomatch", "receipt")]);
    fetchMock.mockResolvedValue(res(200));
    await dispatchTagEvent("e1", ["meeting"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(db.webhookDelivery.create).toHaveBeenCalledTimes(2);
    const row = db.webhookDelivery.create.mock.calls[0][0].data;
    expect(row).toMatchObject({ event: "email.tagged", status: "success", responseCode: 200, attempts: 1 });
    const payload = JSON.parse(row.payload);
    expect(payload).toMatchObject({ event: "email.tagged", tags: ["meeting"] });
    expect(payload.email).toMatchObject({ id: "e1", gmailId: "g1", from: "Alice <alice@x.com>", allTags: ["meeting"], summary: "sum" });
  });

  it("records failures (400 not retried, 500 retried) and never throws", async () => {
    db.webhook.findMany.mockResolvedValue([hook("bad", "*"), hook("down", "*")]);
    fetchMock.mockImplementation(async (url: string) => (url.includes("bad") ? res(400) : res(500)));
    const p = dispatchTagEvent("e1", ["receipt"]);
    await vi.advanceTimersByTimeAsync(2500);
    await expect(p).resolves.toBeUndefined();
    const rows = db.webhookDelivery.create.mock.calls.map((c) => c[0].data);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.webhookId === "bad")).toMatchObject({ status: "failed", responseCode: 400, attempts: 1, error: "HTTP 400" });
    expect(rows.find((r) => r.webhookId === "down")).toMatchObject({ status: "failed", responseCode: 500, attempts: 3 });
  });

  it("swallows DB errors", async () => {
    db.email.findUnique.mockRejectedValue(new Error("db down"));
    db.webhook.findMany.mockResolvedValue([]);
    await expect(dispatchTagEvent("e1", ["receipt"])).resolves.toBeUndefined();
  });
});
