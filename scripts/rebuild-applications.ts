/**
 * Re-link every classified email to its board card, oldest first: `npm run rebuild:board`.
 * Idempotent; manual stages are respected. Useful after step extraction was added or after reclassifying.
 */
import { db } from "../lib/db";
import { recomputeApplication, upsertApplication } from "../lib/applications/upsert";

async function main(): Promise<void> {
  const emails = await db.email.findMany({
    where: { status: "classified", category: { not: null } },
    orderBy: { receivedAt: "asc" },
    select: { id: true, category: true, company: true, role: true, receivedAt: true, round: true, roundName: true },
  });
  let linked = 0;
  for (const email of emails) {
    if (await upsertApplication(email)) linked++;
  }
  // Re-derive every card's stage from its emails (picks up stage-mapping changes; manual stages are kept).
  const apps = await db.application.findMany({ select: { id: true } });
  for (const a of apps) await recomputeApplication(a.id);
  console.log(`[rebuild] processed ${emails.length} classified emails, linked ${linked}, recomputed ${apps.length} cards`);
}

main()
  .catch((e) => {
    console.error("[rebuild] failed", e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
