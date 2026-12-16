import { NextResponse } from "next/server";
import { getAuthUrl } from "@/lib/gmail/client";
import { randomToken } from "@/lib/crypto";
import { env } from "@/lib/env";


const STATE_COOKIE = "gmail_oauth_state";

export async function GET() {
  const state = randomToken(24);
  const res = NextResponse.redirect(getAuthUrl(state));
  res.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.APP_URL.startsWith("https://"),
    path: "/api/auth/google",
    maxAge: 600,
  });
  return res;
}
