import { beforeEach, describe, expect, it, vi } from "vitest";

const updateMany = vi.hoisted(() => vi.fn());
vi.mock("../db", () => ({ db: { email: { updateMany } } }));

import { retryAllFailed } from "./retry";

beforeEach(() => updateMany.mockReset());

describe("retryAllFailed", () => {
  it("resets only failed emails to pending with attempts 0 and returns the count", async () => {
    updateMany.mockResolvedValue({ count: 4 });
    expect(await retryAllFailed()).toBe(4);
    expect(updateMany).toHaveBeenCalledWith({
      where: { status: "failed" },
      data: { status: "pending", attempts: 0, lastError: null },
    });
  });

  it("returns 0 when nothing failed", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    expect(await retryAllFailed()).toBe(0);
  });
});
