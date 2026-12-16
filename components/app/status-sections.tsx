import Link from "next/link";
import { RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { reclassifyAction, retryFailedAction, syncNowAction } from "@/app/actions";
import { ActionButton } from "@/components/app/action-button";
import { GeminiDailyChart } from "@/components/app/charts";
import { PipelineBar, ProgressBar } from "@/components/app/progress-bar";
import { EmptyState } from "@/components/app/ui-bits";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CATEGORIES, CATEGORY_META, STAGES } from "@/lib/categories";
import { CATEGORY_COLORS } from "@/lib/category-colors";
import { dayLabel, formatDateTimeLong, formatDuration, relativeTime } from "@/lib/format";
import { STAGE_COLOR, STAGE_LABEL } from "@/lib/stage-meta";
import { describeCron, type StatusPage } from "@/lib/status";
import { cn } from "@/lib/utils";

const number = new Intl.NumberFormat("en-US");
const n = (v: number) => number.format(v);
const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function Dot({ className }: { className: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", className)} aria-hidden />;
}

function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: string; tone?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-lg font-semibold tabular-nums", tone)}>{value}</dd>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function KV({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

export function OverviewCard({ s }: { s: StatusPage }) {
  const c = s.counts;
  return (
    <Card className="lg:col-span-2 xl:col-span-3">
      <CardHeader>
        <CardTitle>Overview</CardTitle>
        <CardDescription>Where every email stands in the pipeline</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
          <Stat label="Total emails" value={n(c.total)} />
          <Stat label="Classified" value={n(c.classified)} />
          <Stat label="Pending" value={n(c.pending)} tone={c.pending > 0 ? "text-amber-600 dark:text-amber-400" : undefined} />
          <Stat label="Failed" value={n(c.failed)} tone={c.failed > 0 ? "text-red-600 dark:text-red-400" : undefined} />
          <Stat label="Skipped" value={n(c.skipped)} />
          <Stat label="Priority emails" value={n(s.priority)} />
          <Stat label="Cards on board" value={n(s.cards)} />
        </dl>
        <div className="flex flex-col gap-1.5">
          <PipelineBar counts={c} className="h-3" />
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <li className="flex items-center gap-1.5"><Dot className="bg-green-500" />Classified</li>
            <li className="flex items-center gap-1.5"><Dot className="bg-gray-400" />Skipped</li>
            <li className="flex items-center gap-1.5"><Dot className="bg-red-500" />Failed</li>
            <li className="flex items-center gap-1.5"><Dot className="bg-amber-500" />Pending</li>
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

function pushLine(s: StatusPage, now: Date): { text: string; title?: string; tone: string } {
  const { watchExpiry, pushConfigured } = s.account;
  if (!pushConfigured) return { text: "Not configured", tone: "text-muted-foreground" };
  if (!watchExpiry) return { text: "Configured, watch not started", tone: "text-amber-600 dark:text-amber-400" };
  const exact = formatDateTimeLong(watchExpiry, s.timezone);
  if (new Date(watchExpiry).getTime() > now.getTime()) return { text: `Active until ${exact}`, title: relativeTime(watchExpiry, now), tone: "text-green-700 dark:text-green-400" };
  return { text: `Expired ${exact}`, tone: "text-red-600 dark:text-red-400" };
}

export function SyncCard({ s }: { s: StatusPage }) {
  const now = new Date(s.generatedAt);
  const { account, schedule, runStats24h: r, timezone } = s;
  const push = pushLine(s, now);
  const rate = r.runs > 0 ? `${Math.round((r.success / r.runs) * 100)}%` : "—";
  return (
    <Card className="xl:col-span-1">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Sync
          {s.syncing ? (
            <span className="flex items-center gap-1.5 text-xs font-normal text-green-700 dark:text-green-400" role="status">
              <span className="size-2 animate-pulse rounded-full bg-green-500" aria-hidden />
              Syncing now…
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>Gmail fetch plus Gemini classification</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="flex flex-col gap-1.5">
          <KV label="Account">
            {account.email ? <span className="break-all">{account.email}</span> : <Link href="/settings" className="text-primary underline-offset-2 hover:underline">Connect Gmail</Link>}
          </KV>
          <KV label="Last sync">
            {s.lastSyncedAt ? (
              <span title={formatDateTimeLong(s.lastSyncedAt, timezone)}>
                {relativeTime(s.lastSyncedAt, now)} <span className="text-xs text-muted-foreground">· {formatDateTimeLong(s.lastSyncedAt, timezone)}</span>
              </span>
            ) : (
              "Never"
            )}
          </KV>
          <KV label="Next sync">
            {s.syncing ? (
              "In progress"
            ) : schedule.nextSyncAt ? (
              <span title={formatDateTimeLong(schedule.nextSyncAt, timezone)}>{new Date(schedule.nextSyncAt) > now ? relativeTime(schedule.nextSyncAt, now) : "any moment"}</span>
            ) : (
              "—"
            )}
          </KV>
          <KV label="Schedule"><span title={schedule.syncCron}>{describeCron(schedule.syncCron)}</span></KV>
          <KV label="Next digest">
            {schedule.nextDigestAt ? (
              <span title={formatDateTimeLong(schedule.nextDigestAt, timezone)}>
                {relativeTime(schedule.nextDigestAt, now)} <span className="text-xs text-muted-foreground">({describeCron(schedule.digestCron)})</span>
              </span>
            ) : (
              <span title={schedule.digestCron}>{describeCron(schedule.digestCron)}</span>
            )}
          </KV>
          <KV label="Last digest">
            {s.lastDigest ? (
              <span title={s.lastDigest.emailedAt ? `Emailed ${formatDateTimeLong(s.lastDigest.emailedAt, timezone)}` : "Not emailed"}>
                {s.lastDigest.date}
                {s.lastDigest.emailedAt ? "" : " (not emailed)"}
              </span>
            ) : (
              "None yet"
            )}
          </KV>
          <KV label="Push (Gmail watch)"><span className={push.tone} title={push.title}>{push.text}</span></KV>
          <KV label="History cursor">{account.historySet ? "Set" : "Not set yet"}</KV>
        </dl>

        <div className="flex flex-col gap-2 border-t pt-3">
          <p className="text-xs font-medium text-muted-foreground">Last 24 hours</p>
          <dl className="grid grid-cols-3 gap-3">
            <Stat label="Runs" value={n(r.runs)} />
            <Stat label="Success rate" value={rate} tone={r.errors > 0 ? "text-amber-600 dark:text-amber-400" : undefined} />
            <Stat label="Avg duration" value={formatDuration(r.avgDurationMs)} />
            <Stat label="Fetched" value={n(r.fetched)} />
            <Stat label="Classified" value={n(r.classified)} />
            <Stat label="Errors" value={n(r.errors)} tone={r.errors > 0 ? "text-red-600 dark:text-red-400" : undefined} />
          </dl>
        </div>

        <ActionButton action={syncNowAction} size="sm" icon={<RefreshCwIcon aria-hidden />} className="w-fit">
          Sync now
        </ActionButton>
      </CardContent>
    </Card>
  );
}

const STATUS_STYLE: Record<string, string> = {
  success: "bg-green-500/15 text-green-800 dark:text-green-300",
  error: "bg-red-500/15 text-red-800 dark:text-red-300",
  locked: "bg-gray-500/15 text-gray-700 dark:text-gray-300",
  running: "bg-blue-500/15 text-blue-800 dark:text-blue-300",
};

function RunStatusBadge({ status, error }: { status: string; error: string | null }) {
  return (
    <Badge variant="ghost" className={cn(STATUS_STYLE[status] ?? STATUS_STYLE.locked)} title={error ?? (status === "locked" ? "Another process held the sync lease" : undefined)}>
      {status === "running" ? <span className="size-1.5 animate-pulse rounded-full bg-blue-500" aria-hidden /> : null}
      {status}
    </Badge>
  );
}

export function SyncHistoryCard({ s }: { s: StatusPage }) {
  const now = new Date(s.generatedAt);
  return (
    <Card className="lg:col-span-2 xl:col-span-3">
      <CardHeader>
        <CardTitle>Sync history</CardTitle>
        <CardDescription>Last {s.recentRuns.length || 25} runs, newest first</CardDescription>
      </CardHeader>
      <CardContent>
        {s.recentRuns.length === 0 ? (
          <EmptyState title="No sync runs recorded yet" hint="Runs appear here after the next sync (cron, push, webhook, MCP or Sync now)." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Started</TableHead>
                <TableHead>Trigger</TableHead>
                <TableHead className="text-right">Duration</TableHead>
                <TableHead className="text-right">Fetched</TableHead>
                <TableHead className="text-right">Classified</TableHead>
                <TableHead className="text-right">Skipped</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Remaining</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.recentRuns.map((r) => (
                <RunRows key={r.id} run={r} now={now} tz={s.timezone} />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function RunRows({ run: r, now, tz }: { run: StatusPage["recentRuns"][number]; now: Date; tz: string }) {
  const num = "text-right tabular-nums";
  return (
    <>
      <TableRow>
        <TableCell title={formatDateTimeLong(r.startedAt, tz)} className="whitespace-nowrap">{relativeTime(r.startedAt, now)}</TableCell>
        <TableCell><Badge variant="outline">{r.trigger}</Badge></TableCell>
        <TableCell className={num}>{r.status === "running" ? "…" : formatDuration(r.durationMs)}</TableCell>
        <TableCell className={num}>{n(r.fetched)}</TableCell>
        <TableCell className={num}>{n(r.classified)}</TableCell>
        <TableCell className={num}>{n(r.skipped)}</TableCell>
        <TableCell className={cn(num, r.failed > 0 && "text-red-600 dark:text-red-400")}>{n(r.failed)}</TableCell>
        <TableCell className={num}>{n(r.remaining)}</TableCell>
        <TableCell><RunStatusBadge status={r.status} error={r.error} /></TableCell>
      </TableRow>
      {r.status === "error" && r.error ? (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={9} className="whitespace-normal pt-0 pb-2 text-xs text-red-700 dark:text-red-300">
            {r.error}
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

export function GeminiCard({ s }: { s: StatusPage }) {
  const { gemini, geminiDaily, geminiCalls24h: c } = s;
  const pct = gemini.limit > 0 ? Math.min(100, (gemini.used / gemini.limit) * 100) : 0;
  const limitReached = gemini.used >= gemini.limit;
  const models = Object.entries(c.byModel).sort((a, b) => b[1] - a[1]);
  const chartData = geminiDaily.days.map((d) => ({ day: dayLabel(d.date), used: d.used }));
  const hasUsage = geminiDaily.days.some((d) => d.used > 0);
  return (
    <Card className="xl:col-span-2">
      <CardHeader>
        <CardTitle>Gemini</CardTitle>
        <CardDescription>Request budget and model health</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <p className={cn("text-sm", limitReached && "text-amber-600 dark:text-amber-400")}>
            Today: <span className="font-semibold tabular-nums">{n(gemini.used)} / {n(gemini.limit)}</span> requests
            {limitReached ? " — limit reached, resumes tomorrow" : null}
          </p>
          <ProgressBar
            className="h-2"
            label={`${gemini.used} of ${gemini.limit} Gemini requests used today`}
            segments={[{ pct, className: limitReached ? "bg-amber-500" : "bg-primary" }]}
          />
          <dl className="mt-1 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <KV label="Primary model"><code className="text-xs">{gemini.model}</code></KV>
            <KV label="Fallback model">{geminiDaily.fallbackModel ? <code className="text-xs">{geminiDaily.fallbackModel}</code> : "None"}</KV>
          </dl>
        </div>

        {hasUsage ? <GeminiDailyChart data={chartData} limit={geminiDaily.limit} /> : <EmptyState title="No Gemini requests in the last 7 days" />}

        <div className="flex flex-col gap-2 border-t pt-3">
          <p className="text-xs font-medium text-muted-foreground">Calls in the last 24 hours</p>
          {c.total === 0 ? (
            <p className="text-sm text-muted-foreground">No calls recorded.</p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <Stat label="Total" value={n(c.total)} />
                <Stat label="OK" value={n(c.ok)} />
                <Stat label="Failed" value={n(c.failed)} tone={c.failed > 0 ? "text-red-600 dark:text-red-400" : undefined} />
                <Stat label="Fallback" value={n(c.fallback)} tone={c.fallback > 0 ? "text-amber-600 dark:text-amber-400" : undefined} />
                <Stat label="Avg latency" value={formatDuration(c.avgLatencyMs)} />
              </dl>
              <ul className="flex flex-wrap gap-2 text-xs">
                {models.map(([model, count]) => (
                  <li key={model}><Badge variant="secondary" className="font-mono">{model} · {n(count)}</Badge></li>
                ))}
              </ul>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function BreakdownRow({ href, label, count, max, dot, bar }: { href: string; label: string; count: number; max: number; dot: string; bar: string }) {
  return (
    <li>
      <Link href={href} className="group flex flex-col gap-1 rounded-md px-1 py-1 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50">
        <span className="flex items-center justify-between gap-2 text-sm">
          <span className="flex items-center gap-2"><Dot className={dot} />{label}</span>
          <span className="tabular-nums text-muted-foreground group-hover:text-foreground">{n(count)}</span>
        </span>
        <ProgressBar className="h-1.5" label={`${count} ${label}`} segments={[{ pct: max > 0 ? (count / max) * 100 : 0, className: bar }]} />
      </Link>
    </li>
  );
}

export function BreakdownCard({ s }: { s: StatusPage }) {
  const catMax = Math.max(0, ...Object.values(s.byCategory));
  const stageMax = Math.max(0, ...Object.values(s.byStage));
  return (
    <Card className="lg:col-span-2 xl:col-span-3">
      <CardHeader>
        <CardTitle>Breakdown</CardTitle>
        <CardDescription>Classified emails by category, and cards by board stage</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-2">
        <section aria-label="By category">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">By category</h3>
          {catMax === 0 ? (
            <EmptyState title="No classified emails yet" />
          ) : (
            <ul className="flex flex-col gap-1">
              {CATEGORIES.map((cat) => (
                <BreakdownRow
                  key={cat}
                  href={`/emails?category=${cat}`}
                  label={CATEGORY_META[cat].label}
                  count={s.byCategory[cat]}
                  max={catMax}
                  dot={CATEGORY_COLORS[cat].dot}
                  bar={CATEGORY_COLORS[cat].dot}
                />
              ))}
            </ul>
          )}
        </section>
        <section aria-label="Board stages">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Board stages</h3>
          {stageMax === 0 ? (
            <EmptyState title="No cards on the board yet" />
          ) : (
            <ul className="flex flex-col gap-1">
              {STAGES.map((st) => (
                <BreakdownRow
                  key={st}
                  href={`/board?stage=${st}`}
                  label={STAGE_LABEL[st]}
                  count={s.byStage[st]}
                  max={stageMax}
                  dot={CATEGORY_COLORS[STAGE_COLOR[st]].dot}
                  bar={CATEGORY_COLORS[STAGE_COLOR[st]].dot}
                />
              ))}
            </ul>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

export function FailedEmailsCard({ s }: { s: StatusPage }) {
  const now = new Date(s.generatedAt);
  const failed = s.counts.failed;
  return (
    <Card className="lg:col-span-2 xl:col-span-3">
      <CardHeader>
        <CardTitle>Failed emails</CardTitle>
        <CardDescription>
          {failed > 0 ? `${n(failed)} failed${failed > s.failedEmails.length ? `, showing the latest ${s.failedEmails.length}` : ""}` : "Emails that could not be classified"}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {failed === 0 && s.failedEmails.length === 0 ? (
          <EmptyState title="No failures 🎉" />
        ) : (
          <>
            <div>
              <ActionButton action={retryFailedAction} size="sm" variant="outline" icon={<RotateCcwIcon aria-hidden />} confirmMessage={`Re-queue all ${failed} failed emails for classification?`}>
                Retry all failed
              </ActionButton>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Subject</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead className="text-right">Attempts</TableHead>
                  <TableHead>Error</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.failedEmails.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="max-w-64 truncate" title={e.subject}>{e.subject || "(no subject)"}</TableCell>
                    <TableCell className="max-w-48 truncate" title={e.fromAddress}>{e.fromAddress}</TableCell>
                    <TableCell className="text-right tabular-nums">{e.attempts}</TableCell>
                    <TableCell className="max-w-72 truncate text-red-700 dark:text-red-300" title={e.lastError ?? undefined}>
                      {e.lastError ? truncate(e.lastError, 120) : "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap" title={formatDateTimeLong(e.updatedAt, s.timezone)}>{relativeTime(e.updatedAt, now)}</TableCell>
                    <TableCell>
                      <ActionButton action={reclassifyAction.bind(null, e.id)} size="sm" variant="outline">
                        Re-classify
                      </ActionButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </CardContent>
    </Card>
  );
}
