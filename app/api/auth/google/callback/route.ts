import { NextResponse, type NextRequest } from "next/server";
import { handleOAuthCallback } from "@/lib/gmail/client";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";


const STATE_COOKIE = "gmail_oauth_state";

function redirectTo(path: string) {
  const res = NextResponse.redirect(new URL(path, env.APP_URL));
  res.cookies.delete({ name: STATE_COOKIE, path: "/api/auth/google" });
  return res;
}

function fail(message: string) {
  return redirectTo(`/settings?error=${encodeURIComponent(message)}`);
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const googleError = params.get("error");
  if (googleError) return fail(googleError.slice(0, 200));

  const code = params.get("code");
  const state = params.get("state");
  const cookieState = request.cookies.get(STATE_COOKIE)?.value;
  if (!code || !state || !cookieState || !safeEqual(state, cookieState)) {
    return fail("Invalid OAuth state. Please try connecting again.");
  }

  try {
    await handleOAuthCallback(code);
  } catch (err) {
    console.error("[gmail] OAuth callback failed:", err);
    return fail(err instanceof Error ? err.message.slice(0, 200) : "OAuth failed");
  }
  return redirectTo("/settings?connected=1");
}
