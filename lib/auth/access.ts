import { createHmac } from "node:crypto";
import { safeEqual } from "../crypto";

export const SESSION_COOKIE = "cm_session";
export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;

/** Routes that authenticate themselves (push token / Bearer token) and must stay reachable remotely. */
const SELF_AUTHED_POSTS = new Set(["/api/webhooks/gmail", "/api/webhooks/incoming"]);

/** Subset of process.env read by the access decision (kept explicit so it is trivially testable). */
export type AccessEnv = {
  APP_PASSWORD?: string;
  PUBLIC_URL?: string;
  APP_URL?: string;
  PORT?: string;
  /** "true" makes local requests need a session too. */
  REQUIRE_PASSWORD_LOCALLY?: string;
  /** Bump to invalidate every existing session. Defaults to "1". */
  SESSION_EPOCH?: string;
};

export const MIN_PASSWORD_LENGTH = 12;

/** APP_PASSWORD, or undefined when unset or shorter than 12 characters (a weak password counts as no password). */
export function getAppPassword(raw: string | undefined = process.env.APP_PASSWORD): string | undefined {
  return raw && raw.length >= MIN_PASSWORD_LENGTH ? raw : undefined;
}

/** Reads the access-related variables straight from process.env (the validated env module must not gate every request). */
export function readAccessEnv(): AccessEnv {
  return {
    APP_PASSWORD: process.env.APP_PASSWORD || undefined,
    PUBLIC_URL: process.env.PUBLIC_URL || undefined,
    APP_URL: process.env.APP_URL || undefined,
    PORT: process.env.PORT || undefined,
    REQUIRE_PASSWORD_LOCALLY: process.env.REQUIRE_PASSWORD_LOCALLY || undefined,
    SESSION_EPOCH: process.env.SESSION_EPOCH || undefined,
  };
}

export type AccessDecision =
  | { action: "allow" }
  | { action: "deny"; status: number; message: string; json: boolean }
  | { action: "redirect"; location: string };

export type AccessInput = {
  method: string;
  pathname: string;
  /** Value of the Host header. */
  host: string | null;
  headers: Headers;
  /** Value of the cm_session cookie, if any. */
  cookie: string | undefined;
  env: AccessEnv;
};

/** Cookie value proving the holder knew APP_PASSWORD. Changing the password or SESSION_EPOCH invalidates all sessions. */
export function sessionToken(password: string, epoch: string = "1"): string {
  return createHmac("sha256", `${password}\0${epoch}`).update("session:v1").digest("hex");
}

/** Only same-site relative paths ("/x"). Control characters and backslashes are stripped by browsers, so "/\t/evil.com" would become "//evil.com". */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || /[\x00-\x20\x7f\\]/.test(next)) return "/";
  try {
    const u = new URL(next, "http://x.invalid");
    return u.origin === "http://x.invalid" ? u.pathname + u.search + u.hash : "/";
  } catch {
    return "/";
  }
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

function allowedHosts(env: AccessEnv): Set<string> {
  let port = "3000";
  try {
    const u = new URL(env.APP_URL || "http://localhost:3000");
    port = u.port || (u.protocol === "https:" ? "443" : "80");
  } catch {
    /* keep default */
  }
  const ports = new Set([port]);
  if (env.PORT && /^\d+$/.test(env.PORT)) ports.add(env.PORT);
  const hosts = new Set<string>();
  for (const p of ports) for (const h of ["localhost", "127.0.0.1", "[::1]"]) hosts.add(`${h}:${p}`);
  const pub = hostOf(env.PUBLIC_URL);
  if (pub) hosts.add(pub);
  return hosts;
}

const isLoopbackIp = (ip: string) => ip === "::1" || ip === "127.0.0.1" || ip.startsWith("127.") || ip.startsWith("::ffff:127.");

/** Headers that tunnels/reverse proxies add; their presence means the request did not come straight from loopback. */
function hasForwardingHeaders(headers: Headers): boolean {
  if (headers.has("cf-connecting-ip") || headers.has("forwarded")) return true;
  // Next.js itself sets x-forwarded-for to the socket address (e.g. "::1") on direct local requests,
  // so only a non-loopback entry counts. Tunnels append the real client IP, which is never loopback.
  const xff = headers.get("x-forwarded-for");
  if (xff !== null && xff.split(",").some((ip) => !isLoopbackIp(ip.trim()))) return true;
  for (const name of headers.keys()) if (name.startsWith("ngrok-")) return true;
  return false;
}

function deny(status: number, message: string, json = true): AccessDecision {
  return { action: "deny", status, message, json };
}

/**
 * Pure access decision for the proxy and for server actions.
 * Order: Host allowlist (DNS rebinding) -> self-authenticated webhook exemption -> CSRF -> remote session check.
 */
export function decideAccess(input: AccessInput): AccessDecision {
  const { pathname, headers, cookie, env } = input;
  const method = input.method.toUpperCase();
  const host = input.host?.toLowerCase() ?? null;

  if (!host || !allowedHosts(env).has(host)) return deny(421, "Misdirected request");

  if (method === "POST" && SELF_AUTHED_POSTS.has(pathname)) return { action: "allow" };

  const safeMethod = method === "GET" || method === "HEAD" || method === "OPTIONS";
  if (!safeMethod) {
    if (headers.get("sec-fetch-site") === "cross-site") return deny(403, "Cross-site request blocked");
    const origin = headers.get("origin");
    if (origin !== null) {
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        /* "null" or malformed origin */
      }
      if (originHost !== host) return deny(403, "Origin mismatch");
    }
  }

  const publicHost = hostOf(env.PUBLIC_URL);
  const requireLocally = env.REQUIRE_PASSWORD_LOCALLY === "true";
  const remote = requireLocally || (publicHost !== null && host === publicHost) || hasForwardingHeaders(headers);
  if (!remote) return { action: "allow" };

  // The login page itself must be reachable to obtain a session.
  if (pathname === "/login" && (method === "GET" || method === "HEAD" || method === "POST")) return { action: "allow" };

  const password = getAppPassword(env.APP_PASSWORD);
  if (password && cookie && safeEqual(cookie, sessionToken(password, env.SESSION_EPOCH || "1"))) return { action: "allow" };

  if (pathname === "/api" || pathname.startsWith("/api/")) return deny(404, "Not found");
  if (safeMethod) return { action: "redirect", location: `/login?next=${encodeURIComponent(safeNextPath(pathname))}` };
  return deny(404, "Not found", false);
}
