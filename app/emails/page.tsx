import Link from "next/link";
import { connection } from "next/server";
import type { Prisma } from "@/lib/generated/prisma/client";
import { getDb } from "../_lib/data";
import { EmailsTable, type EmailRow } from "@/components/app/emails-table";
import { DbUnavailable, EmptyState, PageHeader } from "@/components/app/ui-bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { UnclassifiedToggle } from "@/components/app/unclassified-toggle";
import { CATEGORIES, CATEGORY_META, SENTIMENTS, isCategory } from "@/lib/categories";
import { appTimezone, formatDateTime } from "@/lib/format";

const PAGE_SIZE = 50;
const BODY_LIMIT = 4000;
const RANGES = { "24h": 1, "7d": 7, "30d": 30, all: 0 } as const;
type Range = keyof typeof RANGES;

const selectClass =
  "h-8 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || "";

function Filter({ label, name, children }: { label: string; name: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={name} className="text-xs text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

export default async function EmailsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  await connection();
  const db = await getDb();
  if (!db) {
    return (
      <>
        <PageHeader title="Emails" />
        <DbUnavailable />
      </>
    );
  }

  const q = one(sp.q).slice(0, 100);
  const category = one(sp.category);
  const tag = one(sp.tag).toLowerCase().slice(0, 64);
  const sentiment = one(sp.sentiment);
  const rangeRaw = one(sp.range);
  const range: Range = rangeRaw in RANGES ? (rangeRaw as Range) : "all";
  const showUnclassified = one(sp.unclassified) === "1";
  const pageNum = Math.max(1, Math.min(10_000, Number.parseInt(one(sp.page), 10) || 1));

  const where: Prisma.EmailWhereInput = {};
  if (q) {
    where.OR = ["subject", "fromAddress", "fromName", "company", "role", "aiSummary"].map((f) => ({
      [f]: { contains: q },
    })) as Prisma.EmailWhereInput[];
  }
  if (isCategory(category)) where.category = category;
  if (tag) where.tags = { some: { tag: { name: tag } } };
  if ((SENTIMENTS as readonly string[]).includes(sentiment)) where.sentiment = sentiment;
  if (RANGES[range]) where.receivedAt = { gte: new Date(new Date().getTime() - RANGES[range] * 24 * 60 * 60 * 1000) };

  // An explicit category filter already implies classified rows, so the toggle is moot then.
  const categoryFiltered = isCategory(category);
  const unclassifiedWhere: Prisma.EmailWhereInput = { ...where, status: { not: "classified" } };
  if (!showUnclassified && !categoryFiltered) where.status = "classified";

  const [total, emails, tagNames, unclassifiedCount] = await Promise.all([
    db.email.count({ where }),
    db.email.findMany({
      where,
      orderBy: { receivedAt: "desc" },
      skip: (pageNum - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { tags: { include: { tag: { select: { name: true } } } } },
    }),
    db.tag.findMany({ select: { name: true }, orderBy: { name: "asc" }, take: 500 }),
    categoryFiltered ? Promise.resolve(0) : db.email.count({ where: unclassifiedWhere }),
  ]);

  const tz = appTimezone();
  const rows: EmailRow[] = emails.map((e) => ({
    id: e.id,
    receivedAt: formatDateTime(e.receivedAt, tz),
    fromName: e.fromName,
    fromAddress: e.fromAddress,
    subject: e.subject,
    aiSummary: e.aiSummary,
    category: e.category,
    company: e.company,
    role: e.role,
    sentiment: e.sentiment,
    eventAt: e.eventAt ? formatDateTime(e.eventAt, tz) : null,
    deadline: e.deadline ? formatDateTime(e.deadline, tz) : null,
    meetingLink: e.meetingLink,
    tags: e.tags.map((t) => t.tag.name),
    status: e.status,
    confidence: e.confidence,
    classifiedBy: e.classifiedBy,
    lastError: e.lastError,
    snippet: e.snippet,
    bodyExcerpt: e.bodyText ? e.bodyText.slice(0, BODY_LIMIT) : null,
  }));

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(q || category || tag || sentiment || rangeRaw || showUnclassified);
  const otherFilters = Boolean(q || category || tag || sentiment || RANGES[range]);
  const href = (p: number, withUnclassified = showUnclassified) => {
    const params = new URLSearchParams();
    if (withUnclassified) params.set("unclassified", "1");
    if (q) params.set("q", q);
    if (isCategory(category)) params.set("category", category);
    if (tag) params.set("tag", tag);
    if (sentiment) params.set("sentiment", sentiment);
    if (rangeRaw) params.set("range", range);
    if (p > 1) params.set("page", String(p));
    const s = params.toString();
    return s ? `/emails?${s}` : "/emails";
  };

  return (
    <>
      <PageHeader title="Emails" description={`${total} ${total === 1 ? "email" : "emails"}`} />

      <form method="get" action="/emails" className="mb-4 flex flex-wrap items-end gap-3">
        <Filter label="Search" name="q">
          <Input id="q" name="q" defaultValue={q} placeholder="Subject, sender, organization…" className="w-56" />
        </Filter>
        <Filter label="Category" name="category">
          <select id="category" name="category" defaultValue={category} className={selectClass}>
            <option value="">All</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_META[c].label}
              </option>
            ))}
          </select>
        </Filter>
        <Filter label="Tag" name="tag">
          <select id="tag" name="tag" defaultValue={tag} className={selectClass}>
            <option value="">All</option>
            {tagNames.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </Filter>
        <Filter label="Sentiment" name="sentiment">
          <select id="sentiment" name="sentiment" defaultValue={sentiment} className={selectClass}>
            <option value="">Any</option>
            {SENTIMENTS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Filter>
        <Filter label="Range" name="range">
          <select id="range" name="range" defaultValue={range} className={selectClass}>
            <option value="all">All time</option>
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
          </select>
        </Filter>
        <UnclassifiedToggle checked={showUnclassified} count={unclassifiedCount} disabled={categoryFiltered} />
        <Button type="submit">Apply</Button>
        {hasFilters ? (
          <Link href="/emails" className={buttonVariants({ variant: "ghost" })}>
            Clear
          </Link>
        ) : null}
      </form>

      {rows.length === 0 ? (
        !showUnclassified && !categoryFiltered && unclassifiedCount > 0 ? (
          <EmptyState
            title={
              otherFilters
                ? `No classified emails match these filters — ${unclassifiedCount} unclassified ${unclassifiedCount === 1 ? "matches" : "match"}`
                : `No classified emails yet — ${unclassifiedCount} ${unclassifiedCount === 1 ? "is" : "are"} waiting for classification`
            }
            href={href(1, true)}
            cta="Show unclassified"
          />
        ) : hasFilters ? (
          <EmptyState title="No emails match these filters" href="/emails" cta="Clear filters" />
        ) : (
          <EmptyState
            title="No emails yet"
            hint="Connect Gmail and run a sync to import your inbox."
            href="/settings"
            cta="Connect Gmail"
          />
        )
      ) : (
        <EmailsTable rows={rows} />
      )}

      {pages > 1 ? (
        <nav aria-label="Pagination" className="mt-4 flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {pageNum} of {pages}
          </span>
          <div className="flex gap-2">
            {pageNum > 1 ? (
              <Link href={href(pageNum - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Previous
              </Link>
            ) : null}
            {pageNum < pages ? (
              <Link href={href(pageNum + 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Next
              </Link>
            ) : null}
          </div>
        </nav>
      ) : null}
    </>
  );
}
