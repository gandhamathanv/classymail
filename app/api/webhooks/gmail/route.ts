import { after } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { runSyncAndClassify } from "@/lib/jobs";
import { jsonError } from "@/lib/webhooks/http";
import { verifyPushToken } from "@/lib/webhooks/verify";


const envelope = z.object({
  message: z.object({ data: z.string().min(1), messageId: z.string().optional() }).loose(),
  subscription: z.string().optional(),
});

const notification = z.object({
  emailAddress: z.string(),
  historyId: z.union([z.string(), z.number()]),
});

/** Gmail Pub/Sub push receiver. Public endpoint, authenticated by the shared `?token=` secret. */
export async function POST(request: Request) {
  const token = new URL(request.url).searchParams.get("token");
  if (!verifyPushToken(token, env.GMAIL_PUSH_TOKEN)) return jsonError(401, "Unauthorized");

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return jsonError(400, "Invalid JSON body");
  }
  const env_ = envelope.safeParse(json);
  if (!env_.success) return jsonError(400, "Invalid Pub/Sub envelope");

  let inner: z.infer<typeof notification>;
  try {
    inner = notification.parse(JSON.parse(Buffer.from(env_.data.message.data, "base64").toString("utf8")));
  } catch {
    return jsonError(400, "Invalid notification data");
  }

  console.log(`[gmail-push] historyId=${inner.historyId} messageId=${env_.data.message.messageId ?? "-"}`);
  // Ack immediately; sync is incremental from the stored historyId, so the pushed id is informational.
  after(async () => {
    try {
      await runSyncAndClassify("push");
    } catch (e) {
      console.error("[gmail-push] sync failed", e);
    }
  });
  return new Response(null, { status: 204 });
}
