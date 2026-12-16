import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_BODY_BYTES, parseBody } from "./http";

const schema = z.object({ name: z.string() });
const json = { "Content-Type": "application/json" };

describe("parseBody", () => {
  it("returns 415 for non-JSON content types", async () => {
    const req = new Request("http://x/", { method: "POST", headers: { "Content-Type": "text/plain" }, body: '{"name":"x"}' });
    const r = await parseBody(req, schema);
    expect(r.ok === false && r.response.status).toBe(415);
    const none = await parseBody(new Request("http://x/", { method: "POST", body: "{}" }), schema);
    // fetch defaults string bodies to text/plain
    expect(none.ok === false && none.response.status).toBe(415);
  });

  it("accepts application/json with a charset", async () => {
    const req = new Request("http://x/", { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: '{"name":"x"}' });
    expect(await parseBody(req, schema)).toEqual({ ok: true, data: { name: "x" } });
  });

  it("returns 413 for an oversize chunked body and stops reading", async () => {
    let pulls = 0;
    const chunk = new Uint8Array(16 * 1024).fill(97);
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulls++;
        if (pulls > 100) return c.close();
        c.enqueue(chunk);
      },
    });
    const req = new Request("http://x/", { method: "POST", headers: json, body, duplex: "half" } as RequestInit);
    const r = await parseBody(req, schema);
    expect(r.ok === false && r.response.status).toBe(413);
    expect(pulls).toBeLessThan(20);
    expect(MAX_BODY_BYTES).toBe(65536);
  });

  it("returns 413 from a declared content-length without reading", async () => {
    const req = new Request("http://x/", { method: "POST", headers: { ...json, "Content-Length": "999999" }, body: "{}" });
    const r = await parseBody(req, schema);
    expect(r.ok === false && r.response.status).toBe(413);
  });

  it("returns 400 for invalid JSON and validation errors", async () => {
    const bad = await parseBody(new Request("http://x/", { method: "POST", headers: json, body: "{" }), schema);
    expect(bad.ok === false && bad.response.status).toBe(400);
    const inv = await parseBody(new Request("http://x/", { method: "POST", headers: json, body: "{}" }), schema);
    expect(inv.ok === false && inv.response.status).toBe(400);
  });
});
