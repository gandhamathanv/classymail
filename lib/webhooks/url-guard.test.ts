import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lookup = vi.fn();
vi.mock("node:dns/promises", () => ({ lookup: (...a: unknown[]) => lookup(...a) }));

import { assertSafeWebhookUrl, isPrivateAddress, pinnedLookup, UnsafeWebhookUrlError } from "./url-guard";

const resolvesTo = (...addrs: string[]) =>
  lookup.mockResolvedValue(addrs.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));

beforeEach(() => {
  lookup.mockReset();
  delete process.env.ALLOW_PRIVATE_WEBHOOKS;
});
afterEach(() => {
  delete process.env.ALLOW_PRIVATE_WEBHOOKS;
});

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "100.127.255.255", "0.0.0.0", "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254",
    "198.18.0.1", "198.19.255.255", "2002:7f00:1::", "2002:a9fe:a9fe::1", "2001::1", "2001:0:4136:e378::1",
    "64:ff9b:1::1", "fec0::1", "feff::1",
  ])("rejects %s", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "198.20.0.1", "198.17.255.255", "2002:0808:0808::1", "2001:db9::1"])(
    "allows %s",
    (ip) => expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("assertSafeWebhookUrl", () => {
  it("allows public hosts", async () => {
    resolvesTo("93.184.216.34");
    await expect(assertSafeWebhookUrl("https://example.com/hook")).resolves.toBeInstanceOf(URL);
  });

  it("allows public IPv6", async () => {
    resolvesTo("2606:4700:4700::1111");
    await expect(assertSafeWebhookUrl("https://example.com/")).resolves.toBeDefined();
  });

  it("rejects hosts resolving to private/metadata addresses", async () => {
    for (const ip of ["10.0.0.5", "169.254.169.254", "127.0.0.1", "::1", "fd00::1", "fe80::1"]) {
      resolvesTo(ip);
      await expect(assertSafeWebhookUrl("https://evil.example/")).rejects.toBeInstanceOf(UnsafeWebhookUrlError);
    }
  });

  it("rejects when any resolved address is private", async () => {
    resolvesTo("93.184.216.34", "192.168.0.10");
    await expect(assertSafeWebhookUrl("https://mixed.example/")).rejects.toThrow(/private/);
  });

  it("rejects literal IP URLs without DNS", async () => {
    await expect(assertSafeWebhookUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("http://[::1]:8080/")).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects credentials, non-http schemes, bad URLs and DNS failures", async () => {
    await expect(assertSafeWebhookUrl("https://user:pw@example.com/")).rejects.toThrow(/credentials/);
    await expect(assertSafeWebhookUrl("ftp://example.com/")).rejects.toThrow(/http/);
    await expect(assertSafeWebhookUrl("file:///etc/passwd")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("not a url")).rejects.toThrow(/Invalid/);
    lookup.mockRejectedValue(new Error("ENOTFOUND"));
    await expect(assertSafeWebhookUrl("https://nx.example/")).rejects.toThrow(/resolve/);
  });

  it("ALLOW_PRIVATE_WEBHOOKS=true permits private targets but still enforces scheme and credentials", async () => {
    process.env.ALLOW_PRIVATE_WEBHOOKS = "true";
    await expect(assertSafeWebhookUrl("http://localhost:5678/webhook")).resolves.toBeDefined();
    await expect(assertSafeWebhookUrl("ftp://localhost/")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("http://u:p@localhost/")).rejects.toThrow();
  });
});

describe("pinnedLookup", () => {
  const run = (host: string, opts: { all?: boolean } = { all: true }) =>
    new Promise<{ err: Error | null; address?: unknown; family?: number }>((resolve) =>
      pinnedLookup(host, opts, (err, address, family) => resolve({ err, address, family })),
    );

  it("rejects when any resolved address is private", async () => {
    resolvesTo("93.184.216.34", "127.0.0.1");
    const r = await run("rebind.example");
    expect(r.err).toBeInstanceOf(UnsafeWebhookUrlError);
  });

  it("rejects metadata and mapped-private addresses", async () => {
    resolvesTo("169.254.169.254");
    expect((await run("a.example")).err).toBeInstanceOf(UnsafeWebhookUrlError);
    resolvesTo("::ffff:10.0.0.1");
    expect((await run("b.example")).err).toBeInstanceOf(UnsafeWebhookUrlError);
  });

  it("returns the vetted addresses for public hosts", async () => {
    resolvesTo("93.184.216.34");
    expect(await run("ok.example")).toEqual({ err: null, address: [{ address: "93.184.216.34", family: 4 }], family: undefined });
    expect(await run("ok.example", {})).toEqual({ err: null, address: "93.184.216.34", family: 4 });
  });

  it("allows private addresses only with ALLOW_PRIVATE_WEBHOOKS=true", async () => {
    process.env.ALLOW_PRIVATE_WEBHOOKS = "true";
    resolvesTo("127.0.0.1");
    expect((await run("local.example")).err).toBeNull();
  });

  it("fails closed on resolution errors", async () => {
    lookup.mockRejectedValue(new Error("ENOTFOUND"));
    expect((await run("nx.example")).err).toBeInstanceOf(UnsafeWebhookUrlError);
  });
});
