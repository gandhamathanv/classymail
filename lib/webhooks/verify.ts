import { hmacSha256, safeEqual } from "../crypto";

/**
 * Signature header value: `sha256=<hex hmac-sha256(secret, timestamp + "." + body)>`.
 * Receivers should recompute it over the raw request body and compare in constant time.
 */
export function signPayload(secret: string, timestamp: string | number, body: string): string {
  return `sha256=${hmacSha256(secret, `${timestamp}.${body}`)}`;
}

/** Validate an `Authorization: Bearer <token>` header against the expected token. */
export function verifyBearer(header: string | null | undefined, expected: string | null | undefined): boolean {
  if (!header || !expected) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  return safeEqual(match[1].trim(), expected);
}

/** Validate the shared `?token=` secret on the Gmail Pub/Sub push URL. */
export function verifyPushToken(token: string | null | undefined, expected: string | null | undefined): boolean {
  if (!token || !expected) return false;
  return safeEqual(token, expected);
}
