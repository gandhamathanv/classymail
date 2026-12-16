import { describe, expect, it } from "vitest";
import { extractBody, getHeader, htmlToText, parseFrom } from "./parse";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

describe("headers", () => {
  it("looks up headers case-insensitively", () => {
    expect(getHeader([{ name: "SUBJECT", value: "Hi" }], "Subject")).toBe("Hi");
    expect(getHeader([], "Subject")).toBeNull();
    expect(getHeader(undefined, "Subject")).toBeNull();
  });

  it("parses From variants", () => {
    expect(parseFrom('"Acme, Inc." <Info@Acme.com>')).toEqual({ name: "Acme, Inc.", address: "info@acme.com" });
    expect(parseFrom("Jane Doe <jane@x.com>")).toEqual({ name: "Jane Doe", address: "jane@x.com" });
    expect(parseFrom("jane@x.com")).toEqual({ name: null, address: "jane@x.com" });
    expect(parseFrom("<jane@x.com>")).toEqual({ name: null, address: "jane@x.com" });
    expect(parseFrom(null)).toEqual({ name: null, address: "" });
  });
});

describe("extractBody", () => {
  it("decodes a simple base64url body", () => {
    const text = "Héllo wörld ✓ ??>>";
    expect(extractBody({ mimeType: "text/plain", body: { data: b64(text) } })).toBe(text);
  });

  it("prefers text/plain in nested multipart", () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/plain", body: { data: b64("Plain\n\n  body") } },
            { mimeType: "text/html", body: { data: b64("<p>HTML body</p>") } },
          ],
        },
        { mimeType: "application/pdf", filename: "a.pdf", body: { attachmentId: "x" } },
      ],
    };
    expect(extractBody(payload)).toBe("Plain body");
  });

  it("falls back to stripped HTML", () => {
    const html = "<html><head><style>p{color:red}</style></head><body><p>Hi&nbsp;there &amp; welcome</p><script>x()</script><div>Bye</div></body></html>";
    expect(extractBody({ mimeType: "text/html", body: { data: b64(html) } })).toBe("Hi there & welcome Bye");
  });

  it("trims to the max length", () => {
    const out = extractBody({ mimeType: "text/plain", body: { data: b64("a ".repeat(5000)) } });
    expect(out.length).toBe(4000);
  });

  it("returns empty string for missing payload", () => {
    expect(extractBody(undefined)).toBe("");
  });
});

describe("htmlToText", () => {
  it("decodes numeric entities and tolerates invalid ones", () => {
    expect(htmlToText("<b>&#65;&#x42;</b> &#99999999; &unknown;")).toBe("AB &unknown;");
  });
});
