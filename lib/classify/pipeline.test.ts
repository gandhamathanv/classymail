import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  email: { count: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  classifyBatch: vi.fn(),
}));
vi.mock("../db", () => ({ db: m }));
vi.mock("../env", () => ({ env: { CLASSIFY_BATCH_SIZE: 1 } }));
vi.mock("../tags", () => ({ applyTags: vi.fn() }));
vi.mock("../applications/upsert", () => ({ upsertApplication: vi.fn() }));
vi.mock("./prefilter", () => ({ prefilter: () => null, hasPriorityKeyword: () => false }));
vi.mock("./gemini", () => ({ classifyBatch: m.classifyBatch }));
vi.mock("./limiter", async (orig) => ({
  ...(await orig<typeof import("./limiter")>()),
  limiter: { acquire: vi.fn() },
  withRetry: (fn: () => Promise<unknown>) => fn(),
}));

import { classifyPending } from "./pipeline";

const mail = (id: string) => ({ id, fromAddress: "a@b.c", fromName: null, subject: "s", snippet: "", bodyText: "", receivedAt: new Date(0) });

beforeEach(() => {
  vi.resetAllMocks();
  m.email.count.mockResolvedValue(3);
  m.email.findMany.mockResolvedValue([mail("a"), mail("b"), mail("c")]);
  m.classifyBatch.mockResolvedValue({ results: [], failed: [] });
});

describe("classifyPending shouldContinue", () => {
  it("processes every batch when it keeps returning true", async () => {
    await classifyPending({ shouldContinue: () => true });
    expect(m.classifyBatch).toHaveBeenCalledTimes(3);
  });

  it("stops between batches once it returns false and reports the rest as remaining", async () => {
    let calls = 0;
    const r = await classifyPending({ shouldContinue: () => ++calls <= 1 });
    expect(m.classifyBatch).toHaveBeenCalledTimes(1);
    expect(r.remaining).toBe(3);
  });
});
