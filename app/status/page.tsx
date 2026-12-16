import { connection } from "next/server";
import { PageHeader } from "@/components/app/ui-bits";
import { StatusRefresher } from "@/components/app/status-refresher";
import { BreakdownCard, FailedEmailsCard, GeminiCard, OverviewCard, SyncCard, SyncHistoryCard } from "@/components/app/status-sections";
import { formatDateTimeLong } from "@/lib/format";
import { getStatusPage } from "@/lib/status";

export const metadata = { title: "Status · ClassyMail" };

/** Access is enforced by proxy.ts like every other page; the data layer degrades to empty values and never throws. */
export default async function StatusPage() {
  await connection();
  const s = await getStatusPage();
  return (
    <>
      <PageHeader title="Status" description={`Updated ${formatDateTimeLong(s.generatedAt, s.timezone)} · refreshes every 30s`} />
      <StatusRefresher />
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <OverviewCard s={s} />
        <SyncCard s={s} />
        <GeminiCard s={s} />
        <SyncHistoryCard s={s} />
        <BreakdownCard s={s} />
        <FailedEmailsCard s={s} />
      </div>
    </>
  );
}
