import { NextResponse } from "next/server";
import type { ZodType } from "zod";

export function jsonError(status: number, error: string, details?: unknown): NextResponse {
  return NextResponse.json(details === undefined ? { error } : { error, details }, { status });
}

export const MAX_BODY_BYTES = 64 * 1024;

type Parsed<T> = { ok: true; data: T } | { ok: false; response: NextResponse };

/** Read at most MAX_BODY_BYTES from the request stream; null when the cap is exceeded. */
async function readCapped(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Read a size-capped JSON body and validate it against a zod schema. */
export async function parseBody<T>(request: Request, schema: ZodType<T>): Promise<Parsed<T>> {
  // Requiring JSON forces a CORS preflight for cross-site callers (text/plain "simple" requests are rejected).
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return { ok: false, response: jsonError(415, "Content-Type must be application/json") };
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return { ok: false, response: jsonError(413, "Payload too large") };
  const text = await readCapped(request);
  if (text === null) return { ok: false, response: jsonError(413, "Payload too large") };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, response: jsonError(400, "Invalid JSON body") };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, response: jsonError(400, "Validation failed", parsed.error.issues) };
  }
  return { ok: true, data: parsed.data };
}

/** Show only the last 4 characters of a signing secret. */
export function maskSecret(secret: string): string {
  return `****${secret.slice(-4)}`;
}
