import type { PrismaClient } from "@/lib/generated/prisma/client";

/**
 * The UI must render even when the environment is incomplete (lib/db validates the whole env
 * at import time). Import it lazily and fall back to null so pages can show an empty state.
 */
export async function getDb(): Promise<PrismaClient | null> {
  try {
    return (await import("@/lib/db")).db;
  } catch (e) {
    console.warn("[ui] database unavailable:", e instanceof Error ? e.message.split("\n")[0] : e);
    return null;
  }
}

export async function gmailConnected(): Promise<boolean> {
  try {
    return await (await import("@/lib/gmail/client")).isConnected();
  } catch {
    return false;
  }
}

const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/** Minimal, throw-free reads of the env values the UI displays. */
export function uiEnv() {
  return {
    appUrl: clean(process.env.APP_URL) ?? "http://localhost:3000",
    publicUrl: clean(process.env.PUBLIC_URL),
    pubsubTopic: clean(process.env.GMAIL_PUBSUB_TOPIC),
    geminiModel: clean(process.env.GEMINI_MODEL) ?? "gemini-2.5-flash-lite",
    incomingToken: clean(process.env.INCOMING_WEBHOOK_TOKEN),
  };
}

export type ActionResult = { ok: true; message: string } | { ok: false; error: string };
