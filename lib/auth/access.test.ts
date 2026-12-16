import { describe, expect, it } from "vitest";
import { decideAccess, getAppPassword, safeNextPath, sessionToken, type AccessEnv } from "./access";

const PASSWORD = "correct-horse-battery";
const env: AccessEnv = { APP_PASSWORD: PASSWORD, PUBLIC_URL: "https://mail.example.com", APP_URL: "http://localhost:3000" };

function run(opts: {
  method?: string;
  pathname?: string;
  host?: string;
  headers?: Record<string, string>;
  cookie?: string;
  env?: AccessEnv;
}) {
  return decideAccess({
    method: opts.method ?? "GET",
    pathname: opts.pathname ?? "/",
    host: opts.host ?? "localhost:3000",
    headers: new Headers(opts.headers),
    cookie: opts.cookie,
    env: opts.env ?? env,
  });
}

const remote = { host: "mail.example.com" };

describe("decideAccess", () => {
  it("rejects a foreign Host with 421", () => {
    expect(run({ host: "evil.tld:3000" })).toMatchObject({ action: "deny", status: 421 });
    expect(run({ host: "evil.tld", pathname: "/api/webhooks/gmail", method: "POST" })).toMatchObject({ status: 421 });
  });

  it("allows local GET without a session", () => {
    expect(run({})).toEqual({ action: "allow" });
    expect(run({ host: "127.0.0.1:3000" })).toEqual({ action: "allow" });
    expect(run({ host: "[::1]:3000" })).toEqual({ action: "allow" });
  });

  it("returns 404 JSON for unauthenticated remote API requests and redirects pages", () => {
    expect(run({ ...remote, pathname: "/api/webhooks" })).toMatchObject({ action: "deny", status: 404, json: true });
    expect(run({ ...remote, pathname: "/emails" })).toEqual({ action: "redirect", location: "/login?next=%2Femails" });
  });

  it("exempts exactly the two self-authenticated POST webhooks remotely", () => {
    expect(run({ ...remote, method: "POST", pathname: "/api/webhooks/gmail" })).toEqual({ action: "allow" });
    expect(run({ ...remote, method: "POST", pathname: "/api/webhooks/incoming" })).toEqual({ action: "allow" });
    expect(run({ ...remote, method: "POST", pathname: "/api/webhooks/abc" })).toMatchObject({ status: 404 });
    expect(run({ ...remote, method: "GET", pathname: "/api/webhooks/gmail" })).toMatchObject({ status: 404 });
    expect(run({ ...remote, method: "POST", pathname: "/api/webhooks/gmail/" })).toMatchObject({ status: 404 });
  });

  it("allows remote requests with a valid session and rejects a wrong one", () => {
    const cookie = sessionToken(PASSWORD);
    expect(run({ ...remote, pathname: "/emails", cookie })).toEqual({ action: "allow" });
    expect(run({ ...remote, pathname: "/emails", cookie: "nope" })).toMatchObject({ action: "redirect" });
    expect(run({ ...remote, pathname: "/emails", cookie: sessionToken("other-password-12") })).toMatchObject({ action: "redirect" });
  });

  it("fails closed remotely when APP_PASSWORD is unset", () => {
    const e = { ...env, APP_PASSWORD: undefined };
    expect(run({ ...remote, pathname: "/emails", env: e, cookie: sessionToken("") })).toMatchObject({ action: "redirect" });
    expect(run({ ...remote, pathname: "/api/webhooks", env: e })).toMatchObject({ status: 404 });
    expect(run({ ...remote, method: "POST", pathname: "/api/webhooks/gmail", env: e })).toEqual({ action: "allow" });
  });

  it("treats forwarding headers on a local Host as remote", () => {
    for (const h of <Record<string, string>[]>[{ "x-forwarded-for": "1.2.3.4" }, { "cf-connecting-ip": "1.2.3.4" }, { "ngrok-trace-id": "x" }]) {
      expect(run({ pathname: "/emails", headers: h })).toMatchObject({ action: "redirect" });
    }
  });

  it("treats loopback-only x-forwarded-for (set by Next itself for direct requests) as local", () => {
    expect(run({ headers: { "x-forwarded-for": "::1" } })).toEqual({ action: "allow" });
    expect(run({ headers: { "x-forwarded-for": "127.0.0.1" } })).toEqual({ action: "allow" });
    expect(run({ headers: { "x-forwarded-for": "::1, 1.2.3.4" }, pathname: "/emails" })).toMatchObject({ action: "redirect" });
  });

  it("keeps /login reachable remotely", () => {
    expect(run({ ...remote, pathname: "/login" })).toEqual({ action: "allow" });
    expect(run({ ...remote, method: "POST", pathname: "/login" })).toEqual({ action: "allow" });
  });

  it("blocks cross-site and Origin-mismatched mutations", () => {
    expect(run({ method: "POST", pathname: "/api/webhooks", headers: { "sec-fetch-site": "cross-site" } })).toMatchObject({ status: 403 });
    expect(run({ method: "POST", pathname: "/api/webhooks", headers: { origin: "https://evil.tld" } })).toMatchObject({ status: 403 });
    expect(run({ method: "POST", pathname: "/api/webhooks", headers: { origin: "null" } })).toMatchObject({ status: 403 });
    expect(run({ method: "POST", pathname: "/api/webhooks", headers: { origin: "http://localhost:3000" } })).toEqual({ action: "allow" });
    expect(run({ method: "POST", pathname: "/api/webhooks", headers: { "sec-fetch-site": "same-origin" } })).toEqual({ action: "allow" });
  });

  it("does not apply CSRF checks to cross-site GETs (OAuth callback)", () => {
    expect(run({ pathname: "/api/auth/google/callback", headers: { "sec-fetch-site": "cross-site" } })).toEqual({ action: "allow" });
  });

  it("uses the port from APP_URL", () => {
    const e = { ...env, APP_URL: "http://localhost:4000" };
    expect(run({ host: "localhost:4000", env: e })).toEqual({ action: "allow" });
    expect(run({ host: "localhost:3000", env: e })).toMatchObject({ status: 421 });
  });
});

describe("safeNextPath", () => {
  it.each([
    ["//evil.com", "/"],
    ["/\\evil.com", "/"],
    ["https://evil.com", "/"],
    ["evil", "/"],
    ["", "/"],
    [null, "/"],
    ["/emails?x=1", "/emails?x=1"],
    ["/\t/evil.com", "/"],
    ["/\n/evil.com", "/"],
    ["/\\evil.com", "/"],
    ["/emails?q=1", "/emails?q=1"],
    ["/a#frag", "/a#frag"],
  ])("%s -> %s", (input, out) => expect(safeNextPath(input)).toBe(out));
});

describe("getAppPassword", () => {
  it("treats unset, empty and short (<12) passwords as unset", () => {
    expect(getAppPassword(undefined)).toBeUndefined();
    expect(getAppPassword("")).toBeUndefined();
    expect(getAppPassword("short-11-ch")).toBeUndefined();
    expect(getAppPassword("exactly12chr")).toBe("exactly12chr");
  });
});

describe("short APP_PASSWORD", () => {
  it("never authenticates remotely, even with a matching cookie", () => {
    const e = { ...env, APP_PASSWORD: "short" };
    expect(run({ ...remote, pathname: "/emails", env: e, cookie: sessionToken("short") })).toMatchObject({ action: "redirect" });
  });
});

describe("SESSION_EPOCH", () => {
  it("invalidates sessions minted under another epoch", () => {
    const cookie = sessionToken(PASSWORD);
    expect(sessionToken(PASSWORD, "2")).not.toBe(cookie);
    expect(run({ ...remote, pathname: "/emails", cookie, env: { ...env, SESSION_EPOCH: "2" } })).toMatchObject({ action: "redirect" });
    expect(run({ ...remote, pathname: "/emails", cookie: sessionToken(PASSWORD, "2"), env: { ...env, SESSION_EPOCH: "2" } })).toEqual({ action: "allow" });
  });
});

describe("REQUIRE_PASSWORD_LOCALLY", () => {
  const strict = { ...env, REQUIRE_PASSWORD_LOCALLY: "true" };
  it("requires a session for local requests", () => {
    expect(run({ pathname: "/emails", env: strict })).toEqual({ action: "redirect", location: "/login?next=%2Femails" });
    expect(run({ pathname: "/api/emails", env: strict })).toMatchObject({ status: 404 });
    expect(run({ pathname: "/emails", env: strict, cookie: sessionToken(PASSWORD) })).toEqual({ action: "allow" });
  });
  it("keeps /login and the self-authenticated webhooks reachable", () => {
    expect(run({ pathname: "/login", env: strict })).toEqual({ action: "allow" });
    expect(run({ method: "POST", pathname: "/api/webhooks/gmail", env: strict })).toEqual({ action: "allow" });
  });
  it("is off unless exactly \"true\"", () => {
    expect(run({ pathname: "/emails", env: { ...env, REQUIRE_PASSWORD_LOCALLY: "false" } })).toEqual({ action: "allow" });
  });
});
