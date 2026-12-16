"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeEqual } from "@/lib/crypto";
import { getAppPassword, safeNextPath, SESSION_COOKIE, SESSION_MAX_AGE_S, sessionToken } from "@/lib/auth/access";

const FAIL_DELAY_MS = 500;
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

// In-memory (single process, single user): failure timestamps within the window and a lockout deadline. Resets on restart.
let failures: number[] = [];
let lockedUntil = 0;

function isLockedOut(now: number): boolean {
  return now < lockedUntil;
}

function recordFailure(now: number): void {
  failures = failures.filter((t) => now - t < WINDOW_MS);
  failures.push(now);
  if (failures.length >= MAX_FAILURES) {
    lockedUntil = now + WINDOW_MS;
    failures = [];
  }
}

async function isHttps(): Promise<boolean> {
  const h = await headers();
  if (h.get("x-forwarded-proto")?.split(",")[0].trim() === "https") return true;
  try {
    const pub = process.env.PUBLIC_URL ? new URL(process.env.PUBLIC_URL) : null;
    return !!pub && pub.protocol === "https:" && pub.host === h.get("host")?.toLowerCase();
  } catch {
    return false;
  }
}

export async function loginAction(formData: FormData): Promise<void> {
  const password = getAppPassword();
  const given = formData.get("password");
  const rawNext = formData.get("next");
  const next = safeNextPath(typeof rawNext === "string" ? rawNext : null);

  if (isLockedOut(Date.now())) redirect(`/login?error=locked&next=${encodeURIComponent(next)}`);

  if (!password || typeof given !== "string" || !safeEqual(given, password)) {
    recordFailure(Date.now());
    await new Promise((r) => setTimeout(r, FAIL_DELAY_MS));
    redirect(`/login?error=1&next=${encodeURIComponent(next)}`);
  }

  (await cookies()).set(SESSION_COOKIE, sessionToken(password, process.env.SESSION_EPOCH || "1"), {
    httpOnly: true,
    secure: await isHttps(),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_S,
  });
  redirect(next);
}

export async function logoutAction(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
