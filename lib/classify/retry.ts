import { db } from "../db";

/** Put every failed email back in the queue (attempts reset) so the next sync re-classifies it. Returns how many. */
export async function retryAllFailed(): Promise<number> {
  const { count } = await db.email.updateMany({
    where: { status: "failed" },
    data: { status: "pending", attempts: 0, lastError: null },
  });
  return count;
}
