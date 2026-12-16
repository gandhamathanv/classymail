import { db } from "../db";
import { env } from "../env";
import { getGmail } from "./client";
import { GMAIL_COST, gmailCall } from "./quota";

const RENEW_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function startWatch(): Promise<{ historyId: string; expiration: Date }> {
  const topicName = env.GMAIL_PUBSUB_TOPIC;
  if (!topicName) throw new Error("GMAIL_PUBSUB_TOPIC is not configured; cannot start Gmail push watch");
  const { gmail, email } = await getGmail();
  const { data } = await gmailCall(
    GMAIL_COST.watch,
    () =>
      gmail.users.watch({
        userId: "me",
        requestBody: { topicName, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" },
      }),
    "watch",
  );
  if (!data.historyId || !data.expiration) throw new Error("Gmail watch returned an incomplete response");
  const expiration = new Date(Number(data.expiration));
  // Never write historyId here: it would make the first sync skip the initial backfill.
  await db.account.update({ where: { email }, data: { watchExpiry: expiration } });
  return { historyId: data.historyId, expiration };
}

export async function renewWatchIfNeeded(): Promise<boolean> {
  if (!env.GMAIL_PUBSUB_TOPIC) return false;
  const account = await db.account.findFirst();
  if (!account) return false;
  if (account.watchExpiry && account.watchExpiry.getTime() - Date.now() >= RENEW_WINDOW_MS) return false;
  await startWatch();
  return true;
}

export async function stopWatch(): Promise<void> {
  const account = await db.account.findFirst();
  if (!account) return;
  const { gmail } = await getGmail();
  await gmailCall(GMAIL_COST.watch, () => gmail.users.stop({ userId: "me" }), "stop");
  await db.account.update({ where: { id: account.id }, data: { watchExpiry: null } });
}
