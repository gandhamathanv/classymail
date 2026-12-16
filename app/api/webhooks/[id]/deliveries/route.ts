import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError } from "@/lib/webhooks/http";


export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await db.webhook.findUnique({ where: { id }, select: { id: true } }))) return jsonError(404, "Webhook not found");
  const deliveries = await db.webhookDelivery.findMany({
    where: { webhookId: id },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return NextResponse.json({ deliveries });
}
