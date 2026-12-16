import Link from "next/link";
import { connection } from "next/server";
import { SparklesIcon, VideoIcon } from "lucide-react";
import { getDb, gmailConnected } from "./_lib/data";
import { generateSummaryAction } from "./actions";
import { ActionButton } from "@/components/app/action-button";
import { CategoryChart, DailyChart, type DailyDatum } from "@/components/app/charts";
import { SyncStatusCard } from "@/components/app/sync-status-card";
import { Markdown } from "@/components/app/markdown";
import { CategoryBadge, DbUnavailable, EmptyState, PageHeader } from "@/components/app/ui-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CATEGORIES, PRIORITY_CATEGORIES, type Category } from "@/lib/categories";
import { CATEGORY_COLORS } from "@/lib/category-colors";
import { addDays, appTimezone, dayKey, dayLabel, formatDateTimeLong, relativeTime, startOfDay } from "@/lib/format";
import { getSyncStatus } from "@/lib/status";
import { cn } from "@/lib/utils";

const DAY = 24 * 60 * 60 * 1000;

function safeUrl(u: string | null): string | null {
  if (!u) return null;
  try {
    const p = new URL(u);
    return p.protocol === "https:" || p.protocol === "http:" ? p.toString() : null;
  } catch {
    return null;
  }
}

function Kpi({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </CardHeader>
    </Card>
  );
}

export default async function DashboardPage() {
  await connection();
  const db = await getDb();
  if (!db) {
    return (
      <>
        <PageHeader title="Dashboard" />
        <DbUnavailable />
      </>
    );
  }

  const now = new Date();
  const tz = appTimezone();
  const today = dayKey(now, tz);
  const startToday = startOfDay(today, tz);
  const start14 = startOfDay(addDays(today, -13), tz);
  const since30 = new Date(now.getTime() - 30 * DAY);
  const in7 = new Date(now.getTime() + 7 * DAY);

  const [connected, cards, actionCards, meetings7, positive30, classifiedToday, summary, upcoming, grouped, last14, positiveNotes, syncStatus] =
    await Promise.all([
      gmailConnected(),
      db.application.count(),
      db.application.count({ where: { stage: "action" } }),
      db.email.count({ where: { category: "meeting", eventAt: { gte: now, lte: in7 } } }),
      db.email.count({
        where: { category: { in: ["update", "receipt"] }, receivedAt: { gte: since30 } },
      }),
      db.email.count({ where: { status: "classified", classifiedAt: { gte: startToday } } }),
      db.dailySummary.findUnique({ where: { date: today } }),
      db.email.findMany({ where: { eventAt: { gte: now } }, orderBy: { eventAt: "asc" }, take: 20 }),
      db.email.groupBy({
        by: ["category"],
        where: { status: "classified", receivedAt: { gte: since30 } },
        _count: { _all: true },
      }),
      db.email.findMany({
        where: { receivedAt: { gte: start14 } },
        select: { receivedAt: true, category: true },
        take: 5000,
      }),
      db.email.findMany({
        where: { category: { in: ["update", "receipt"] } },
        orderBy: { receivedAt: "desc" },
        take: 6,
      }),
      getSyncStatus(now),
    ]);

  const categoryData = grouped
    .filter((g) => g.category)
    .map((g) => ({ category: g.category as string, count: g._count._all }))
    .sort((a, b) => b.count - a.count || CATEGORIES.indexOf(a.category as Category) - CATEGORIES.indexOf(b.category as Category));

  const buckets = new Map<string, DailyDatum>();
  for (let i = 13; i >= 0; i--) {
    const key = addDays(today, -i);
    buckets.set(key, { day: dayLabel(key), priority: 0, other: 0 });
  }
  for (const e of last14) {
    const b = buckets.get(dayKey(e.receivedAt, tz));
    if (!b) continue;
    if (e.category && PRIORITY_CATEGORIES.includes(e.category as Category)) b.priority++;
    else b.other++;
  }
  const dailyData = [...buckets.values()];
  const dailyTotal = dailyData.reduce((n, d) => n + d.priority + d.other, 0);

  return (
    <>
      <PageHeader title="Dashboard" description={`Today in ${tz}`} />

      {!connected ? (
        <EmptyState
          className="mb-6"
          title="Connect Gmail to get started"
          hint="Link your inbox and ClassyMail will sort your mail automatically."
          href="/settings"
          cta="Connect Gmail"
        />
      ) : null}

      <div className="mb-2 flex justify-end">
        <Link href="/board" className="text-sm text-primary underline-offset-2 hover:underline">
          Open board →
        </Link>
      </div>
      <section aria-label="Key figures" className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Board cards" value={cards} />
        <Kpi label="Meetings upcoming" value={meetings7} hint="next 7 days" />
        <Kpi label="Action needed" value={actionCards} />
        <Kpi label="Good news" value={positive30} hint="last 30 days" />
        <Kpi label="Classified today" value={classifiedToday} />
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Today&apos;s summary</CardTitle>
            <CardDescription>{today}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {summary ? (
              <Markdown source={summary.markdown} />
            ) : (
              <EmptyState title="No summary yet today" hint="Generate one from today's classified emails." />
            )}
            <div>
              <ActionButton
                action={generateSummaryAction.bind(null, today)}
                variant="outline"
                size="sm"
                icon={<SparklesIcon aria-hidden />}
              >
                {summary ? "Regenerate" : "Generate now"}
              </ActionButton>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent positive notes</CardTitle>
            <CardDescription>Latest updates and receipts</CardDescription>
          </CardHeader>
          <CardContent>
            {positiveNotes.length === 0 ? (
              <EmptyState title="Nothing yet" hint="Good news will show up here." />
            ) : (
              <ul className="flex flex-col gap-3">
                {positiveNotes.map((e) => (
                  <li key={e.id} className="flex flex-col gap-1 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{e.company ?? e.fromName ?? e.fromAddress}</span>
                      <CategoryBadge category={e.category} />
                    </div>
                    <p className="line-clamp-2 text-xs text-muted-foreground">{e.aiSummary ?? e.subject}</p>
                    <p className="text-xs text-muted-foreground">{relativeTime(e.receivedAt, now)}</p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <SyncStatusCard status={syncStatus} className="lg:col-span-3" />

        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Upcoming meetings &amp; events</CardTitle>
            <CardDescription>Times shown in {tz}</CardDescription>
          </CardHeader>
          <CardContent>
            {upcoming.length === 0 ? (
              <EmptyState title="No meetings scheduled" hint="Meeting and event dates will appear here." />
            ) : (
              <ol className="flex flex-col gap-2">
                {upcoming.map((e) => {
                  const link = safeUrl(e.meetingLink);
                  const color = CATEGORY_COLORS[(e.category as Category) ?? "other"] ?? CATEGORY_COLORS.other;
                  return (
                    <li
                      key={e.id}
                      className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-l-4 px-3 py-2 text-sm", color.border)}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">
                          {e.company ?? e.fromName ?? e.fromAddress}
                          {e.role ? <span className="font-normal text-muted-foreground"> · {e.role}</span> : null}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatDateTimeLong(e.eventAt!, tz)} · {relativeTime(e.eventAt!, now)}
                        </p>
                      </div>
                      <CategoryBadge category={e.category} />
                      {link ? (
                        <a
                          href={link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={buttonVariants({ variant: "outline", size: "sm" })}
                        >
                          <VideoIcon aria-hidden />
                          Join
                        </a>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>Categories</CardTitle>
            <CardDescription>Emails per category, last 30 days</CardDescription>
          </CardHeader>
          <CardContent>
            {categoryData.length === 0 ? (
              <EmptyState title="No classified emails yet" />
            ) : (
              <CategoryChart data={categoryData} />
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Emails per day</CardTitle>
            <CardDescription>Last 14 days, priority vs other</CardDescription>
          </CardHeader>
          <CardContent>
            {dailyTotal === 0 ? <EmptyState title="No emails in the last 14 days" /> : <DailyChart data={dailyData} />}
          </CardContent>
        </Card>
      </div>

      <p className="mt-6 text-xs text-muted-foreground">
        <Link href="/emails" className="underline underline-offset-2">
          Browse all emails
        </Link>
      </p>
    </>
  );
}
