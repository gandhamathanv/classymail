import Link from "next/link";
import { connection } from "next/server";
import { CheckIcon, MailIcon, RefreshCwIcon } from "lucide-react";
import { getDb } from "../_lib/data";
import { emailSummaryAction, generateSummaryAction } from "../actions";
import { ActionButton } from "@/components/app/action-button";
import { Markdown } from "@/components/app/markdown";
import { DbUnavailable, EmptyState, PageHeader } from "@/components/app/ui-bits";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { appTimezone, dayKey, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Stats is free-form JSON; surface top-level numbers and one level of nested numeric maps. */
function statChips(raw: string): { label: string; value: number }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const out: { label: string; value: number }[] = [];
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "number") out.push({ label: k.replace(/_/g, " "), value: v });
    else if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) {
        if (typeof v2 === "number" && v2 > 0) out.push({ label: k2.replace(/_/g, " "), value: v2 });
      }
    }
  }
  return out.slice(0, 12);
}

export default async function SummariesPage({ searchParams }: { searchParams: Promise<{ date?: string | string[] }> }) {
  const sp = await searchParams;
  await connection();
  const db = await getDb();
  if (!db) {
    return (
      <>
        <PageHeader title="Summaries" />
        <DbUnavailable />
      </>
    );
  }

  const list = await db.dailySummary.findMany({ orderBy: { date: "desc" }, take: 90 });
  const requested = Array.isArray(sp.date) ? sp.date[0] : sp.date;
  const selected = list.find((s) => s.date === requested) ?? list[0] ?? null;
  const tz = appTimezone();
  const targetDate = selected?.date ?? dayKey(new Date(), tz);

  return (
    <>
      <PageHeader
        title="Summaries"
        description="Daily digest history"
        actions={
          <>
            <ActionButton
              action={generateSummaryAction.bind(null, targetDate)}
              variant="outline"
              size="sm"
              icon={<RefreshCwIcon aria-hidden />}
            >
              {selected ? "Regenerate" : "Generate today"}
            </ActionButton>
            <ActionButton
              action={emailSummaryAction.bind(null, targetDate)}
              variant="outline"
              size="sm"
              icon={<MailIcon aria-hidden />}
            >
              Email me this
            </ActionButton>
          </>
        }
      />

      {list.length === 0 ? (
        <EmptyState
          title="No summaries yet"
          hint="Generate today's digest, or wait for the scheduled one."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
          <nav aria-label="Summary history">
            <ul className="flex max-h-[70vh] flex-col gap-1 overflow-y-auto">
              {list.map((s) => {
                const active = s.date === selected?.date;
                return (
                  <li key={s.id}>
                    <Link
                      href={`/summaries?date=${s.date}`}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex flex-col gap-1.5 rounded-lg border px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                        active ? "border-foreground/30 bg-muted" : "hover:bg-muted/50",
                      )}
                    >
                      <span className="flex items-center justify-between font-medium">
                        {s.date}
                        {s.emailedAt ? (
                          <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
                            <CheckIcon className="size-3" aria-hidden /> emailed
                          </span>
                        ) : null}
                      </span>
                      <span className="flex flex-wrap gap-1">
                        {statChips(s.stats)
                          .slice(0, 4)
                          .map((c) => (
                            <Badge key={c.label} variant="secondary">
                              {c.label} {c.value}
                            </Badge>
                          ))}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>

          {selected ? (
            <Card>
              <CardHeader>
                <CardTitle>{selected.date}</CardTitle>
                <p className="text-xs text-muted-foreground">
                  Updated {formatDateTime(selected.updatedAt, tz)}
                  {selected.emailedAt ? ` · emailed ${formatDateTime(selected.emailedAt, tz)}` : " · not emailed"}
                </p>
                <div className="flex flex-wrap gap-1">
                  {statChips(selected.stats).map((c) => (
                    <Badge key={c.label} variant="secondary">
                      {c.label} {c.value}
                    </Badge>
                  ))}
                </div>
              </CardHeader>
              <CardContent>
                <Markdown source={selected.markdown} />
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}
    </>
  );
}
