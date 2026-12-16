import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signPayload, verifyBearer, verifyPushToken } from "./verify";

describe("signPayload", () => {
  it("matches a known HMAC-SHA256 vector over `timestamp.body`", () => {
    // Independently computed: HMAC-SHA256(key="secret", msg='1700000000.{"a":1}')
    const expected = createHmac("sha256", "secret").update('1700000000.{"a":1}').digest("hex");
    expect(signPayload("secret", 1700000000, '{"a":1}')).toBe(`sha256=${expected}`);
    expect(signPayload("secret", "1700000000", '{"a":1}')).toBe(`sha256=${expected}`);
  });

  it("changes with secret, timestamp and body", () => {
    const base = signPayload("s", 1, "b");
    expect(signPayload("s2", 1, "b")).not.toBe(base);
    expect(signPayload("s", 2, "b")).not.toBe(base);
    expect(signPayload("s", 1, "b2")).not.toBe(base);
  });
});

describe("verifyBearer", () => {
  it("accepts the right token", () => expect(verifyBearer("Bearer abc123", "abc123")).toBe(true));
  it("rejects a wrong token", () => expect(verifyBearer("Bearer nope", "abc123")).toBe(false));
  it("rejects missing header", () => {
    expect(verifyBearer(null, "abc123")).toBe(false);
    expect(verifyBearer("", "abc123")).toBe(false);
  });
  it("rejects wrong scheme and unset expected token", () => {
    expect(verifyBearer("Basic abc123", "abc123")).toBe(false);
    expect(verifyBearer("Bearer abc123", undefined)).toBe(false);
    expect(verifyBearer("Bearer ", "")).toBe(false);
  });
});

describe("verifyPushToken", () => {
  it("checks tokens", () => {
    expect(verifyPushToken("tok", "tok")).toBe(true);
    expect(verifyPushToken("bad", "tok")).toBe(false);
    expect(verifyPushToken(null, "tok")).toBe(false);
    expect(verifyPushToken("tok", undefined)).toBe(false);
  });
});
