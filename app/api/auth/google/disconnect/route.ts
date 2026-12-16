import { NextResponse } from "next/server";
import { jsonError } from "@/lib/webhooks/http";
import { db } from "@/lib/db";
import { stopWatch } from "@/lib/gmail/watch";


export async function POST(request: Request) {
  // A cross-site <form> cannot send application/json, so this blocks CSRF even if the proxy is bypassed.
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return jsonError(415, "Content-Type must be application/json");
  }
  try {
    await stopWatch();
  } catch (err) {
    console.warn("[gmail] stopWatch failed during disconnect (continuing):", err);
  }
  await db.account.deleteMany();
  return NextResponse.json({ ok: true });
}
