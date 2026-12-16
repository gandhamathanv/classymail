import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class UnsafeWebhookUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeWebhookUrlError";
  }
}

/**
 * Parse an IPv4 dotted quad into 4 octets, or null.
 */
function parseV4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

function isPrivateV4(o: number[]): boolean {
  const [a, b] = o;
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local incl. metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && o[2] === 0) || // 192.0.0.0/24
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expand an IPv6 address into 8 16-bit groups, or null if malformed. */
function parseV6(input: string): number[] | null {
  let ip = input.split("%")[0];
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4Tail) {
    const o = parseV4(v4Tail[1]);
    if (!o) return null;
    ip = ip.slice(0, -v4Tail[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : null;
}

/** True when the literal IP is loopback/private/link-local/CGNAT/metadata/unspecified (fails closed on parse errors). */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const o = parseV4(ip);
    return !o || isPrivateV4(o);
  }
  if (kind === 6) {
    const g = parseV6(ip);
    if (!g) return true;
    if (g.every((x) => x === 0)) return true; // ::
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) -> check the embedded v4
    if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
      return isPrivateV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
    }
    // NAT64 64:ff9b::/96
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
      return isPrivateV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
    }
    // 6to4 2002::/16 embeds an IPv4 address in groups 1-2
    if (g[0] === 0x2002) return isPrivateV4([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]);
    if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo 2001::/32
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // local-use NAT64 64:ff9b:1::/48
    if ((g[0] & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
    return false;
  }
  return true;
}

function allowPrivate(): boolean {
  return process.env.ALLOW_PRIVATE_WEBHOOKS === "true";
}

const PRIVATE_MSG = "URL resolves to a private or internal address (set ALLOW_PRIVATE_WEBHOOKS=true to allow)";

type LookupCallback = (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void;

/**
 * `lookup` for a net/undici connection. It resolves the name and vets the result in the same step
 * that produces the address the socket connects to, so there is no window for DNS rebinding.
 */
export function pinnedLookup(hostname: string, options: { all?: boolean } | undefined, callback: LookupCallback): void {
  lookup(hostname, { all: true }).then(
    (results) => {
      if (results.length === 0) return callback(new UnsafeWebhookUrlError(`Could not resolve host ${hostname}`));
      if (!allowPrivate() && results.some((r) => isPrivateAddress(r.address))) {
        return callback(new UnsafeWebhookUrlError(PRIVATE_MSG));
      }
      if (options?.all) return callback(null, results.map((r) => ({ address: r.address, family: r.family })));
      callback(null, results[0].address, results[0].family);
    },
    () => callback(new UnsafeWebhookUrlError(`Could not resolve host ${hostname}`)),
  );
}

/**
 * SSRF guard for user-supplied webhook URLs. Call it when creating/updating a webhook for early
 * feedback, and before every delivery for scheme/literal-IP checks. The DNS check here is
 * advisory only (a second lookup can differ); delivery connects through `pinnedLookup`, which is
 * what actually enforces the address policy.
 *
 * Escape hatch: `ALLOW_PRIVATE_WEBHOOKS=true` skips the address checks so webhooks can target
 * local services such as n8n on localhost. It is deliberately the one direct `process.env` read
 * (not part of the validated env schema) so it cannot be enabled by accident via a config default.
 * Scheme and credential checks still apply.
 */
export async function assertSafeWebhookUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeWebhookUrlError("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeWebhookUrlError("Only http and https URLs are allowed");
  }
  if (url.username || url.password) {
    throw new UnsafeWebhookUrlError("URLs with embedded credentials are not allowed");
  }
  if (allowPrivate()) return url;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true })).map((a) => a.address);
    } catch {
      throw new UnsafeWebhookUrlError(`Could not resolve host ${host}`);
    }
  }
  if (addresses.length === 0) throw new UnsafeWebhookUrlError(`Could not resolve host ${host}`);
  for (const addr of addresses) {
    if (isPrivateAddress(addr)) {
      throw new UnsafeWebhookUrlError(PRIVATE_MSG);
    }
  }
  return url;
}
