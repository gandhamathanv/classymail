import Link from "next/link";
import { connection } from "next/server";
import { AddCardButton, Board } from "@/components/app/board";
import { STAGE_COLOR, STAGE_LABEL } from "@/lib/stage-meta";
import { EmptyState, PageHeader } from "@/components/app/ui-bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { getBoard, type BoardFilters } from "@/lib/applications/board";
import { STAGES, type Stage } from "@/lib/categories";
import { CATEGORY_COLORS } from "@/lib/category-colors";
import { appTimezone } from "@/lib/format";
import { normalizeTag } from "@/lib/tags";
import { cn } from "@/lib/utils";

type SP = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

const controlClass =
  "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[&>option]:bg-popover";

export default async function BoardPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const stageParam = first(sp.stage);
  const filters: BoardFilters = {
    q: first(sp.q)?.slice(0, 200),
    tag: first(sp.tag)?.slice(0, 48),
    stage: (STAGES as readonly string[]).includes(stageParam ?? "") ? (stageParam as Stage) : undefined,
    hasRound: first(sp.round) === "1" ? true : undefined,
  };
  const filtered = Boolean(filters.q || filters.tag || filters.stage || filters.hasRound);

  await connection();
  let board: Awaited<ReturnType<typeof getBoard>> | null = null;
  try {
    board = await getBoard(filters);
  } catch (e) {
    console.error("[board] failed to load:", e instanceof Error ? e.message : e);
  }

  if (!board) {
    return (
      <>
        <PageHeader title="Board" actions={<AddCardButton />} />
        <EmptyState title="The board could not be loaded" hint="Check the server log and your .env, then reload the page." />
      </>
    );
  }

  const { cards, counts, allTags } = board;
  const total = STAGES.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const summary = `${total} ${total === 1 ? "card" : "cards"} · ${counts.action ?? 0} need action · ${counts.scheduled ?? 0} scheduled`;

  const activeTag = filters.tag ? normalizeTag(filters.tag) : undefined;
  /** Link that sets (or clears) ?tag while preserving the other filters. */
  const tagHref = (tag: string | undefined) => {
    const params = new URLSearchParams();
    if (filters.q) params.set("q", filters.q);
    if (tag) params.set("tag", tag);
    if (filters.stage) params.set("stage", filters.stage);
    if (filters.hasRound) params.set("round", "1");
    const qs = params.toString();
    return qs ? `/board?${qs}` : "/board";
  };
  const chipClass = (active: boolean) =>
    cn(
      "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
      active && "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
    );

  return (
    <>
      <PageHeader title="Board" description={summary} actions={<AddCardButton />} />

      <ul className="mb-4 flex flex-wrap gap-2" aria-label="Column counts">
        {STAGES.map((s) => (
          <li key={s} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs">
            <span className={cn("size-2 rounded-full", CATEGORY_COLORS[STAGE_COLOR[s]].dot)} aria-hidden />
            {STAGE_LABEL[s]}
            <span className="text-muted-foreground tabular-nums">{counts[s] ?? 0}</span>
          </li>
        ))}
      </ul>

      <form method="get" role="search" className="mb-4 flex flex-wrap items-center gap-2">
        <input
          type="search"
          name="q"
          defaultValue={filters.q}
          placeholder="Search organization or topic"
          aria-label="Search"
          className={cn(controlClass, "w-56")}
        />
        <select name="tag" defaultValue={filters.tag ?? ""} aria-label="Tag" className={controlClass}>
          <option value="">All tags</option>
          {allTags.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name} ({t.count})
            </option>
          ))}
        </select>
        <select name="stage" defaultValue={filters.stage ?? ""} aria-label="Stage" className={controlClass}>
          <option value="">All stages</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" name="round" value="1" defaultChecked={filters.hasRound} className="size-4 accent-primary" />
          Has step
        </label>
        <Button type="submit" size="sm" variant="outline">
          Filter
        </Button>
        {filtered ? (
          <Link href="/board" className={buttonVariants({ size: "sm", variant: "ghost" })}>
            Clear
          </Link>
        ) : null}
      </form>

      {allTags.length ? (
        <ul className="mb-4 flex flex-wrap gap-1.5" aria-label="Tags">
          <li>
            <Link href={tagHref(undefined)} aria-current={!filters.tag ? "true" : undefined} className={chipClass(!filters.tag)}>
              All
            </Link>
          </li>
          {allTags.map((t) => {
            const active = activeTag === t.name;
            return (
              <li key={t.name}>
                <Link href={tagHref(t.name)} aria-current={active ? "true" : undefined} className={chipClass(active)}>
                  {t.name}
                  <span className={cn("tabular-nums", active ? "opacity-80" : "text-muted-foreground")}>{t.count}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}

      <Board cards={cards} tz={appTimezone()} now={new Date().toISOString()} filtered={filtered} />
    </>
  );
}
