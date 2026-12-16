import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { runSyncAndClassify } from "@/lib/jobs";
import { applyTags, normalizeTag, removeTags } from "@/lib/tags";
import { jsonError, parseBody } from "@/lib/webhooks/http";
import { verifyBearer } from "@/lib/webhooks/verify";

// A sync can take a while; the caller waits for the result.
export const maxDuration = 300;

const tagAction = z
  .object({
    action: z.literal("tag"),
    emailId: z.string().min(1).optional(),
    gmailId: z.string().min(1).optional(),
    tags: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
    remove: z.boolean().optional(),
  })
  .strict()
  .refine((v) => (v.emailId === undefined) !== (v.gmailId === undefined), {
    message: "Provide exactly one of emailId or gmailId",
  });

const schema = z.discriminatedUnion("action", [
  tagAction,
  z.object({ action: z.literal("sync") }).strict(),
  z.object({ action: z.literal("classify"), emailId: z.string().min(1) }).strict(),
]);

export async function POST(request: Request) {
  if (!verifyBearer(request.headers.get("authorization"), env.INCOMING_WEBHOOK_TOKEN)) {
    return jsonError(401, "Unauthorized");
  }
  const parsed = await parseBody(request, schema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  try {
    if (body.action === "sync") {
      return NextResponse.json({ ok: true, result: await runSyncAndClassify("webhook") });
    }

    if (body.action === "classify") {
      const email = await db.email.findUnique({ where: { id: body.emailId }, select: { id: true } });
      if (!email) return jsonError(404, "Email not found");
      await db.email.update({ where: { id: email.id }, data: { status: "pending", attempts: 0 } });
      return NextResponse.json({ ok: true, result: await runSyncAndClassify("webhook") });
    }

    const email = await db.email.findUnique({
      where: body.emailId !== undefined ? { id: body.emailId } : { gmailId: body.gmailId! },
      select: { id: true },
    });
    if (!email) return jsonError(404, "Email not found");
    if (body.remove) {
      await removeTags(email.id, body.tags);
      return NextResponse.json({ ok: true, emailId: email.id, removed: [...new Set(body.tags.map(normalizeTag).filter(Boolean))] });
    }
    const applied = await applyTags(email.id, body.tags, "webhook");
    return NextResponse.json({ ok: true, emailId: email.id, applied });
  } catch (e) {
    console.error("[webhooks/incoming] failed", e);
    return jsonError(500, "Internal error");
  }
}
