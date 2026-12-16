import Link from "next/link";
import { PipelineBar, ProgressBar } from "@/components/app/progress-bar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTimeLong, relativeTime } from "@/lib/format";
import type { SyncStatus } from "@/lib/status";
import { cn } from "@/lib/utils";

const number = new Intl.NumberFormat("en-US");

/** Compact dashboard summary of the pipeline; the full picture lives on /status. */
export function SyncStatusCard({ status, className }: { status: SyncStatus; className?: string }) {
  const now = new Date(status.generatedAt);
  const { counts, gemini, timezone } = status;
  const geminiPct = gemini.limit > 0 ? Math.min(100, (gemini.used / gemini.limit) * 100) : 0;
  const limitReached = gemini.used >= gemini.limit;
  const next = status.nextSyncAt;
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Sync status</CardTitle>
        <CardDescription>{status.syncing ? "Syncing now…" : "Mail pipeline"}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {status.connected ? (
          <>
            <div className="flex flex-col gap-1.5">
              <PipelineBar counts={counts} className="h-2" />
              <p className="text-xs text-muted-foreground tabular-nums">
                {number.format(counts.classified)} classified · {number.format(counts.pending)} pending · {number.format(counts.failed)} failed ·{" "}
                {number.format(counts.skipped)} skipped
              </p>
            </div>
            <dl className="flex flex-col gap-1">
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">Last sync</dt>
                <dd title={status.lastSyncedAt ? formatDateTimeLong(status.lastSyncedAt, timezone) : undefined}>
                  {status.lastSyncedAt ? relativeTime(status.lastSyncedAt, now) : "Never"}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">Next sync</dt>
                <dd title={next ? formatDateTimeLong(next, timezone) : undefined}>
                  {status.syncing ? "In progress" : next ? (new Date(next) > now ? relativeTime(next, now) : "any moment") : "—"}
                </dd>
              </div>
            </dl>
            <div className="flex flex-col gap-1">
              <p className={cn("flex justify-between gap-2", limitReached && "text-amber-600 dark:text-amber-400")}>
                <span className={cn(!limitReached && "text-muted-foreground")}>Gemini today</span>
                <span className="tabular-nums">
                  {number.format(gemini.used)} / {number.format(gemini.limit)}
                </span>
              </p>
              <ProgressBar
                className="h-1.5"
                label={`${gemini.used} of ${gemini.limit} Gemini requests used today`}
                segments={[{ pct: geminiPct, className: limitReached ? "bg-amber-500" : "bg-primary" }]}
              />
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">Connect Gmail to start syncing.</p>
        )}
        <Link href="/status" className="w-fit text-primary underline-offset-2 hover:underline">
          View status →
        </Link>
      </CardContent>
    </Card>
  );
}
