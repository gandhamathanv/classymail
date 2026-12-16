import { cookies, headers } from "next/headers";
import { decideAccess, readAccessEnv, SESSION_COOKIE } from "./access";

/**
 * Defense in depth for Server Functions, which are reachable by direct POST and must authorize
 * themselves: allow loopback requests, or a valid session when the request came through a tunnel.
 */
export async function isLocalOrSession(): Promise<boolean> {
  const h = await headers();
  const c = await cookies();
  const d = decideAccess({
    method: "POST",
    pathname: "/_server-action",
    host: h.get("host"),
    headers: h,
    cookie: c.get(SESSION_COOKIE)?.value,
    env: readAccessEnv(),
  });
  return d.action === "allow";
}

export async function assertLocalOrSession(): Promise<void> {
  if (!(await isLocalOrSession())) throw new Error("Unauthorized");
}
