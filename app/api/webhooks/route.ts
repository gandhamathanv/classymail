import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { randomToken } from "@/lib/crypto";
import { jsonError, maskSecret, parseBody } from "@/lib/webhooks/http";
import { assertSafeWebhookUrl, UnsafeWebhookUrlError } from "@/lib/webhooks/url-guard";


const createSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    url: z.string().trim().min(1).max(2048),
    filter: z.string().trim().min(1).max(500).default("*"),
  })
  .strict();

export async function GET() {
  const webhooks = await db.webhook.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
  return NextResponse.json({
    webhooks: webhooks.map((w) => ({
      id: w.id,
      name: w.name,
      url: w.url,
      filter: w.filter,
      active: w.active,
      secret: maskSecret(w.secret),
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
    })),
  });
}

export async function POST(request: Request) {
  const body = await parseBody(request, createSchema);
  if (!body.ok) return body.response;
  try {
    await assertSafeWebhookUrl(body.data.url);
  } catch (e) {
    if (e instanceof UnsafeWebhookUrlError) return jsonError(400, e.message);
    throw e;
  }
  const w = await db.webhook.create({ data: { ...body.data, secret: randomToken(32) } });
  // The full secret is returned this one time only.
  return NextResponse.json(
    { id: w.id, name: w.name, url: w.url, filter: w.filter, active: w.active, secret: w.secret, createdAt: w.createdAt },
    { status: 201 },
  );
}
