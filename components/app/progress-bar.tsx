import { cn } from "@/lib/utils";

export type BarSegment = { pct: number; className: string };

/** Stacked horizontal bar. Pure markup, usable from server and client components. */
export function ProgressBar({ segments, label, className }: { segments: BarSegment[]; label: string; className?: string }) {
  return (
    <div role="img" aria-label={label} className={cn("flex h-1 w-full overflow-hidden rounded-full bg-muted", className)}>
      {segments.map((s, i) => (
        <div key={i} className={s.className} style={{ width: `${s.pct}%` }} />
      ))}
    </div>
  );
}

export type PipelineCounts = { classified: number; pending: number; failed: number; skipped: number; total: number };

/** Classified / skipped / failed / pending split of all emails (shared by the sidebar, dashboard card and status page). */
export function PipelineBar({ counts, className }: { counts: PipelineCounts; className?: string }) {
  const pct = (n: number) => (counts.total > 0 ? (n / counts.total) * 100 : 0);
  return (
    <ProgressBar
      className={className}
      label={`${counts.total - counts.pending} of ${counts.total} processed`}
      segments={[
        { pct: pct(counts.classified), className: "bg-green-500" },
        { pct: pct(counts.skipped), className: "bg-gray-400" },
        { pct: pct(counts.failed), className: "bg-red-500" },
        { pct: pct(counts.pending), className: "bg-amber-500" },
      ]}
    />
  );
}
