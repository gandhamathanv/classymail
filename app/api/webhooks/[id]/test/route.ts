import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { deliverOnce, recordDelivery, sampleTagPayload } from "@/lib/webhooks/dispatch";
import { jsonError } from "@/lib/webhooks/http";


export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const webhook = await db.webhook.findUnique({ where: { id } });
  if (!webhook) return jsonError(404, "Webhook not found");
  const payload = sampleTagPayload();
  const result = await deliverOnce(webhook, "email.tagged", payload);
  await recordDelivery(webhook.id, "email.tagged", payload, result);
  return NextResponse.json(result, { status: result.status === "success" ? 200 : 502 });
}
