import Link from "next/link";
import type { ReactNode } from "react";
import { CATEGORY_META, isCategory } from "@/lib/categories";
import { CATEGORY_COLORS, SENTIMENT_DOT, UNCLASSIFIED_BADGE } from "@/lib/category-colors";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function CategoryBadge({ category, className }: { category: string | null | undefined; className?: string }) {
  const known = isCategory(category);
  return (
    <span
      className={cn(
        "inline-flex h-5 w-fit shrink-0 items-center rounded-4xl px-2 text-xs font-medium whitespace-nowrap",
        known ? CATEGORY_COLORS[category].badge : UNCLASSIFIED_BADGE,
        className,
      )}
    >
      {known ? CATEGORY_META[category].label : "Unclassified"}
    </span>
  );
}

export function SentimentDot({ sentiment }: { sentiment: string | null | undefined }) {
  if (!sentiment) return <span className="text-muted-foreground">—</span>;
  return (
    <span
      className={cn("inline-block size-2.5 rounded-full", SENTIMENT_DOT[sentiment] ?? "bg-gray-300")}
      role="img"
      aria-label={`${sentiment} sentiment`}
      title={sentiment}
    />
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

export function EmptyState({
  title,
  hint,
  href,
  cta,
  className,
}: {
  title: string;
  hint?: string;
  href?: string;
  cta?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center",
        className,
      )}
    >
      <p className="text-sm font-medium">{title}</p>
      {hint ? <p className="max-w-sm text-xs text-muted-foreground">{hint}</p> : null}
      {href && cta ? (
        <Link href={href} className={buttonVariants({ size: "sm", className: "mt-1" })}>
          {cta}
        </Link>
      ) : null}
    </div>
  );
}

/** Shown when the database cannot be opened (e.g. incomplete .env). */
export function DbUnavailable() {
  return (
    <EmptyState
      title="Configuration incomplete"
      hint="The database could not be opened. Check your .env (see .env.example) and restart the server."
    />
  );
}

export function PageSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-4">
      <Skeleton className="h-7 w-48" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-20" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-24" />
      ))}
    </div>
  );
}
