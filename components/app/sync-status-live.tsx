"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatDateTimeLong, relativeTime } from "@/lib/format";
import type { SyncStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import { PipelineBar, ProgressBar } from "./progress-bar";

const POLL_MS = 30_000;
const UNCLASSIFIED_HREF = "/emails?unclassified=1";
const number = new Intl.NumberFormat("en-US");

function Row({ dot, label, value, href }: { dot: string; label: string; value: number; href?: string }) {
  const content = (
    <>
      <span className="flex items-center gap-1.5">
        <span className={cn("size-1.5 rounded-full", dot)} aria-hidden />
        {label}
      </span>
      <span className="tabular-nums">{number.format(value)}</span>
    </>
  );
  const base = "flex items-center justify-between";
  return href ? (
    <Link href={href} className={cn(base, "rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50")}>
      {content}
    </Link>
  ) : (
    <div className={base}>{content}</div>
  );
}

export function SyncStatusLive({ initial }: { initial: SyncStatus }) {
  const [status, setStatus] = useState(initial);
  // Seeded from the server snapshot so hydration renders identical relative times.
  const [now, setNow] = useState(() => new Date(initial.generatedAt));

  useEffect(() => {
    let controller: AbortController | null = null;
    const refresh = async () => {
      controller?.abort();
      controller = new AbortController();
      try {
        const res = await fetch("/api/status", { cache: "no-store", signal: controller.signal });
        if (!res.ok) return;
        setStatus((await res.json()) as SyncStatus);
        setNow(new Date());
      } catch {
        // offline or aborted: keep showing the last known state
      }
    };
    const tick = () => {
      setNow(new Date());
      if (document.visibilityState === "visible") void refresh();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    const id = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      controller?.abort();
    };
  }, []);

  if (!status.connected) {
    return <p className="text-xs text-muted-foreground">Connect Gmail to start syncing</p>;
  }

  const { counts, gemini, timezone } = status;
  const limitReached = gemini.used >= gemini.limit;
  const geminiPct = gemini.limit > 0 ? Math.min(100, (gemini.used / gemini.limit) * 100) : 0;
  const nextMs = status.nextSyncAt ? new Date(status.nextSyncAt).getTime() : null;

  return (
    <section aria-label="Sync status" className="flex flex-col gap-2 rounded-md border bg-background/40 p-2.5 text-xs text-muted-foreground">
      <div className="flex flex-col gap-1">
        <Link href="/status" className="w-fit rounded-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">
          Mail pipeline
        </Link>
        <Row dot="bg-green-500" label="Classified" value={counts.classified} />
        <Row dot="bg-amber-500" label="Pending" value={counts.pending} href={counts.pending > 0 ? UNCLASSIFIED_HREF : undefined} />
        {counts.failed > 0 && <Row dot="bg-red-500" label="Failed" value={counts.failed} href={UNCLASSIFIED_HREF} />}
        <Row dot="bg-gray-400" label="Skipped" value={counts.skipped} />
        <PipelineBar counts={counts} />
        <p>
          Priority emails: <span className="tabular-nums text-foreground">{number.format(status.priority)}</span>
        </p>
      </div>

      <div className="flex flex-col gap-0.5">
        <p>
          Last sync:{" "}
          {status.lastSyncedAt ? (
            <span className="text-foreground" title={formatDateTimeLong(status.lastSyncedAt, timezone)}>
              {relativeTime(status.lastSyncedAt, now)}
            </span>
          ) : (
            <span className="text-foreground">Never</span>
          )}
        </p>
        {status.syncing ? (
          <p className="flex items-center gap-1.5 text-foreground">
            <span className="size-1.5 animate-pulse rounded-full bg-green-500" aria-hidden />
            Syncing now…
          </p>
        ) : (
          nextMs !== null && (
            <p>
              Next sync:{" "}
              <span className="text-foreground" title={formatDateTimeLong(nextMs, timezone)}>
                {nextMs > now.getTime() ? relativeTime(nextMs, now) : "any moment"}
              </span>
            </p>
          )
        )}
      </div>

      <div className="flex flex-col gap-1">
        <p className={cn(limitReached && "text-amber-600 dark:text-amber-400")}>
          Gemini today:{" "}
          <span className={cn("tabular-nums", !limitReached && "text-foreground")}>
            {number.format(gemini.used)} / {number.format(gemini.limit)}
          </span>
        </p>
        <ProgressBar
          label={`${gemini.used} of ${gemini.limit} Gemini requests used today`}
          segments={[{ pct: geminiPct, className: limitReached ? "bg-amber-500" : "bg-primary" }]}
        />
        <p className="truncate opacity-70" title={gemini.model}>
          {gemini.model}
        </p>
        {limitReached && <p className="text-amber-600 dark:text-amber-400">limit reached — resumes tomorrow</p>}
      </div>
    </section>
  );
}
