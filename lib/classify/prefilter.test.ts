import { describe, expect, it } from "vitest";
import { prefilter } from "./prefilter";

const base = { fromAddress: "x@example.com", subject: "hello", snippet: "", bodyText: "", gmailLabels: "" };

describe("prefilter", () => {
  it("classifies Gmail promotion and social labels without priority keywords", () => {
    expect(prefilter({ ...base, subject: "Big sale this weekend", gmailLabels: "INBOX,CATEGORY_PROMOTIONS" })?.category).toBe("promotion");
    expect(prefilter({ ...base, gmailLabels: "CATEGORY_SOCIAL" })?.category).toBe("social");
  });

  it("never filters priority keywords, even in promotions", () => {
    for (const subject of ["Invoice #1042", "Action required: verify your account", "Meeting invitation", "Payment due tomorrow", "Security alert", "Reminder: deadline Friday", "Your receipt"]) {
      expect(prefilter({ ...base, subject, gmailLabels: "CATEGORY_PROMOTIONS" }), subject).toBeNull();
    }
    expect(prefilter({ ...base, gmailLabels: "CATEGORY_PROMOTIONS", bodyText: "Please confirm your booking" })).toBeNull();
  });

  it("matches plurals of keywords", () => {
    expect(prefilter({ ...base, subject: "Upcoming deadlines", gmailLabels: "CATEGORY_PROMOTIONS" })).toBeNull();
  });

  it("classifies noreply senders of known newsletters and social networks", () => {
    expect(prefilter({ ...base, fromAddress: "noreply@medium.com", subject: "Daily digest" })?.category).toBe("newsletter");
    expect(prefilter({ ...base, fromAddress: "newsletter@mail.quora.com", subject: "Top stories" })?.category).toBe("social");
  });

  it("does not skip unknown senders or personal mail from known domains", () => {
    expect(prefilter({ ...base, fromAddress: "noreply@somecompany.example", subject: "Hi" })).toBeNull();
    expect(prefilter({ ...base, fromAddress: "alice@medium.com", subject: "Hi" })).toBeNull();
  });

  it("returns null for ordinary mail", () => {
    expect(prefilter({ ...base, fromAddress: "friend@example.org", subject: "Lunch?" })).toBeNull();
  });
});
