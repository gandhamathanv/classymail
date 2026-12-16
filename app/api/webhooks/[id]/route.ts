import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { jsonError, maskSecret, parseBody } from "@/lib/webhooks/http";
import { assertSafeWebhookUrl, UnsafeWebhookUrlError } from "@/lib/webhooks/url-guard";


const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    url: z.string().trim().min(1).max(2048).optional(),
    filter: z.string().trim().min(1).max(500).optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Provide at least one field" });

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await parseBody(request, patchSchema);
  if (!body.ok) return body.response;
  if (!(await db.webhook.findUnique({ where: { id }, select: { id: true } }))) return jsonError(404, "Webhook not found");
  if (body.data.url !== undefined) {
    try {
      await assertSafeWebhookUrl(body.data.url);
    } catch (e) {
      if (e instanceof UnsafeWebhookUrlError) return jsonError(400, e.message);
      throw e;
    }
  }
  const w = await db.webhook.update({ where: { id }, data: body.data });
  return NextResponse.json({
    id: w.id,
    name: w.name,
    url: w.url,
    filter: w.filter,
    active: w.active,
    secret: maskSecret(w.secret),
    updatedAt: w.updatedAt,
  });
}

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await db.webhook.findUnique({ where: { id }, select: { id: true } }))) return jsonError(404, "Webhook not found");
  await db.webhook.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
