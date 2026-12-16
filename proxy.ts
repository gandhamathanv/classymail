import { NextResponse, type NextRequest } from "next/server";
import { decideAccess, readAccessEnv, SESSION_COOKIE } from "@/lib/auth/access";

/**
 * Thin wrapper around decideAccess (lib/auth/access.ts).
 *
 * Reads process.env directly on purpose (readAccessEnv): the validated `env` module pulls in dotenv and
 * requires every secret to be present, which must not gate (or crash) every request at the proxy layer.
 * lib/crypto imports `env` too, but only validates it lazily, so importing decideAccess does not trigger that.
 *
 * Note: Next's dev server serves some endpoints (/_next/mcp, /__nextjs_*) before the proxy runs, so the
 * dev server must never be tunnelled (see instrumentation.ts).
 */
export function proxy(request: NextRequest) {
  const decision = decideAccess({
    method: request.method,
    pathname: request.nextUrl.pathname,
    host: request.headers.get("host"),
    headers: request.headers,
    cookie: request.cookies.get(SESSION_COOKIE)?.value,
    env: readAccessEnv(),
  });
  if (decision.action === "allow") return NextResponse.next();
  if (decision.action === "redirect") return NextResponse.redirect(new URL(decision.location, request.url));
  return decision.json
    ? NextResponse.json({ error: decision.message }, { status: decision.status })
    : new NextResponse(decision.message, { status: decision.status });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
