import { describe, expect, it } from "vitest";
import { classificationResultSchema, geminiResponseSchema, parseBatchResponse } from "./schema";

const valid = {
  id: "a",
  category: "meeting",
  company: "Acme",
  role: "Roadmap",
  sentiment: "positive",
  eventAt: "2026-03-12T14:00:00+05:30",
  deadline: null,
  meetingLink: "https://meet.google.com/abc",
  round: 2,
  roundName: "Reminder 2",
  summary: "Team sync on 12 Mar",
  confidence: 0.9,
  tags: ["meeting", "invoice"],
};

describe("classificationResultSchema", () => {
  it("accepts a valid result", () => {
    expect(classificationResultSchema.safeParse(valid).success).toBe(true);
  });
  it.each([
    ["bad category", { category: "nope" }],
    ["eventAt without offset", { eventAt: "2026-03-12T14:00:00" }],
    ["confidence > 1", { confidence: 1.2 }],
    ["summary too long", { summary: "x".repeat(161) }],
    ["too many tags", { tags: ["a", "b", "c", "d", "e", "f"] }],
    ["bad sentiment", { sentiment: "angry" }],
  ])("rejects %s", (_n, patch) => {
    expect(classificationResultSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
});

describe("untrusted field hardening", () => {
  const parse = (patch: object) => classificationResultSchema.parse({ ...valid, ...patch });
  it.each([
    ["javascript: URL", "javascript:alert(1)"],
    ["data: URL", "data:text/html,<script>1</script>"],
    ["ftp URL", "ftp://example.com/x"],
    ["not a URL", "join my meeting please"],
    ["empty string", ""],
  ])("coerces %s meetingLink to null without failing", (_n, link) => {
    expect(parse({ meetingLink: link }).meetingLink).toBeNull();
  });
  it("keeps http and https links and a null link", () => {
    expect(parse({ meetingLink: "http://example.com/a" }).meetingLink).toBe("http://example.com/a");
    expect(parse({ meetingLink: "https://meet.google.com/abc" }).meetingLink).toBe("https://meet.google.com/abc");
    expect(parse({ meetingLink: null }).meetingLink).toBeNull();
  });
  it("replaces control characters/newlines in company and role, collapses whitespace and trims before truncating", () => {
    const r = parse({ company: "  Acme\n\tCorp\u0000  Ltd ", role: "Roadmap\r\n\r\nIntern" });
    expect(r.company).toBe("Acme Corp Ltd");
    expect(r.role).toBe("Roadmap Intern");
    expect(parse({ company: " ".repeat(10) + "c".repeat(200) }).company).toHaveLength(120);
  });
  it("truncates company and role to 120 chars instead of rejecting", () => {
    const r = parse({ company: "c".repeat(500), role: "r".repeat(121) });
    expect(r.company).toHaveLength(120);
    expect(r.role).toHaveLength(120);
    expect(parse({ company: null, role: "Roadmap" })).toMatchObject({ company: null, role: "Roadmap" });
  });
  it("still returns the result via parseBatchResponse when the link is bad", () => {
    const out = parseBatchResponse({ results: [{ ...valid, meetingLink: "javascript:x", company: "x".repeat(300) }] }, ["a"]);
    expect(out.results[0].meetingLink).toBeNull();
    expect(out.results[0].company).toHaveLength(120);
    expect(out.problems).toEqual([]);
  });
});

describe("round extraction", () => {
  const parse = (patch: object) => classificationResultSchema.parse({ ...valid, ...patch });
  it.each([[0], [21], [1.5], ["2"], [-1], [NaN]])("coerces invalid round %s to null without failing", (round) => {
    expect(parse({ round }).round).toBeNull();
  });
  it("keeps valid rounds and null", () => {
    expect(parse({ round: 1 }).round).toBe(1);
    expect(parse({ round: 20 }).round).toBe(20);
    expect(parse({ round: null }).round).toBeNull();
  });
  it("sanitizes roundName like company/role, truncates to 60 and nulls empty", () => {
    expect(parse({ roundName: "  Reminder\n\t\u0000 2 " }).roundName).toBe("Reminder 2");
    expect(parse({ roundName: "r".repeat(100) }).roundName).toHaveLength(60);
    expect(parse({ roundName: "   " }).roundName).toBeNull();
    expect(parse({ roundName: null }).roundName).toBeNull();
  });
  it("does not discard the result when round fields are garbage", () => {
    const out = parseBatchResponse({ results: [{ ...valid, round: 99, roundName: "x".repeat(200) }] }, ["a"]);
    expect(out.problems).toEqual([]);
    expect(out.results[0]).toMatchObject({ round: null });
    expect(out.results[0].roundName).toHaveLength(60);
  });
});

describe("parseBatchResponse", () => {
  it("drops unknown ids and reports missing ones", () => {
    const out = parseBatchResponse({ results: [valid, { ...valid, id: "zzz" }] }, ["a", "b"]);
    expect(out.results.map((r) => r.id)).toEqual(["a"]);
    expect(out.missingIds).toEqual(["b"]);
    expect(out.problems).toContain("unknown id zzz");
  });
  it("treats invalid entries as missing", () => {
    const out = parseBatchResponse({ results: [{ ...valid, category: "bad" }] }, ["a"]);
    expect(out.results).toEqual([]);
    expect(out.missingIds).toEqual(["a"]);
  });
  it("clamps overlong summary and tags instead of discarding", () => {
    const out = parseBatchResponse({ results: [{ ...valid, summary: "x".repeat(300), tags: ["1", "2", "3", "4", "5", "6", "7"] }] }, ["a"]);
    expect(out.results[0].summary).toHaveLength(160);
    expect(out.results[0].tags).toHaveLength(5);
  });
  it("ignores duplicates and throws on a malformed envelope", () => {
    expect(parseBatchResponse({ results: [valid, valid] }, ["a"]).results).toHaveLength(1);
    expect(() => parseBatchResponse({ nope: [] }, ["a"])).toThrow();
  });
});

describe("geminiResponseSchema", () => {
  it("mirrors the zod fields", () => {
    const item = geminiResponseSchema.properties!.results.items!;
    expect(Object.keys(item.properties!).sort()).toEqual(Object.keys(valid).sort());
    expect(item.required).toHaveLength(Object.keys(valid).length);
    expect(item.properties!.category.enum).toContain("newsletter");
  });
});
