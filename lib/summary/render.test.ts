import { describe, expect, it } from "vitest";
import { dayBounds, fallbackMarkdown, markdownToHtml, todayIn, type DigestStats } from "./render";

const stats: DigestStats = {
  date: "2026-03-10",
  totalEmails: 3,
  priorityEmails: 2,
  counts: { receipt: 1 },
  actionNeeded: [],
  upcoming: [{ company: "Acme", role: "Roadmap", category: "meeting", summary: null, eventAt: "2026-03-12T08:30:00.000Z", deadline: null, meetingLink: "https://meet.example/x" }],
  positives: [{ company: "Beta", role: "", category: "receipt", summary: "Receipt received", eventAt: null, deadline: null, meetingLink: null }],
  issues: [],
  other: [],
};

describe("dayBounds", () => {
  it("computes UTC bounds for IST", () => {
    const { start, end } = dayBounds("2026-03-10", "Asia/Kolkata");
    expect(start.toISOString()).toBe("2026-03-09T18:30:00.000Z");
    expect(end.toISOString()).toBe("2026-03-10T18:30:00.000Z");
  });
  it("handles DST days (23h in New York on spring-forward)", () => {
    const { start, end } = dayBounds("2026-03-08", "America/New_York");
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(23);
  });
  it("todayIn uses the timezone", () => {
    expect(todayIn("Asia/Kolkata", new Date("2026-03-09T20:00:00Z"))).toBe("2026-03-10");
  });
});

describe("fallbackMarkdown", () => {
  it("writes a static note when nothing happened", () => {
    expect(fallbackMarkdown({ ...stats, priorityEmails: 0, upcoming: [] }, "Asia/Kolkata")).toMatch(/No priority emails/);
  });
  it("builds sections from stats", () => {
    const md = fallbackMarkdown(stats, "Asia/Kolkata");
    expect(md).toContain("## 📅 Upcoming meetings and events");
    expect(md).toContain("**Acme - Roadmap**");
    expect(md).toContain("## ✅ Good news");
    expect(md).not.toContain("Issues and warnings");
  });
});

describe("markdownToHtml", () => {
  it("converts and escapes", () => {
    const html = markdownToHtml("# T\n- **a** <script>x</script>\n- https://x.io/p");
    expect(html).toContain("<h1");
    expect(html).toContain("<strong>a</strong>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain('<a href="https://x.io/p"');
  });
});
