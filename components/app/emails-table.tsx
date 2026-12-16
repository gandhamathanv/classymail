"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { RotateCwIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CATEGORIES, CATEGORY_META } from "@/lib/categories";
import { addTagAction, reclassifyAction, removeTagAction, setCategoryAction } from "@/app/actions";
import type { ActionResult } from "@/app/_lib/data";
import { CategoryBadge, SentimentDot } from "./ui-bits";

export type EmailRow = {
  id: string;
  receivedAt: string;
  fromName: string | null;
  fromAddress: string;
  subject: string;
  aiSummary: string | null;
  category: string | null;
  company: string | null;
  role: string | null;
  sentiment: string | null;
  eventAt: string | null;
  deadline: string | null;
  meetingLink: string | null;
  tags: string[];
  status: string;
  confidence: number | null;
  classifiedBy: string | null;
  lastError: string | null;
  snippet: string;
  bodyExcerpt: string | null;
};

const STATUS_LABEL: Record<string, string> = { pending: "Pending", failed: "Failed", skipped: "Skipped" };

function StatusBadge({ status, lastError }: { status: string; lastError: string | null }) {
  return (
    <span
      title={status === "failed" && lastError ? lastError : undefined}
      className="inline-flex h-5 w-fit shrink-0 items-center rounded-4xl bg-muted px-2 text-xs font-medium whitespace-nowrap text-muted-foreground"
    >
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function EmailDialog({ row, onClose }: { row: EmailRow; onClose: () => void }) {
  const [pending, start] = useTransition();
  const [tag, setTag] = useState("");

  function run(action: () => Promise<ActionResult>, after?: () => void) {
    start(async () => {
      try {
        const r = await action();
        if (r.ok) {
          toast.success(r.message);
          after?.();
        } else toast.error(r.error);
      } catch {
        toast.error("Request failed");
      }
    });
  }

  const link = row.meetingLink && /^https?:\/\//i.test(row.meetingLink) ? row.meetingLink : null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="pr-8 leading-snug">{row.subject || "(no subject)"}</DialogTitle>
          <DialogDescription>
            {row.fromName ? `${row.fromName} <${row.fromAddress}>` : row.fromAddress} · {row.receivedAt}
          </DialogDescription>
        </DialogHeader>

        <dl className="flex flex-col gap-1.5">
          <Field label="Category">
            <div className="flex flex-wrap items-center gap-2">
              <CategoryBadge category={row.category} />
              <label className="sr-only" htmlFor="cat-select">
                Change category
              </label>
              <select
                id="cat-select"
                value={row.category ?? ""}
                disabled={pending}
                onChange={(e) => run(() => setCategoryAction(row.id, e.target.value))}
                className="h-7 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
              >
                <option value="" disabled>
                  Set category…
                </option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_META[c].label}
                  </option>
                ))}
              </select>
              <Button
                size="xs"
                variant="outline"
                disabled={pending}
                onClick={() => run(() => reclassifyAction(row.id))}
              >
                <RotateCwIcon aria-hidden />
                Re-classify
              </Button>
            </div>
          </Field>
          <Field label="Organization / topic">{[row.company, row.role].filter(Boolean).join(" · ") || "—"}</Field>
          <Field label="Sentiment">
            <span className="inline-flex items-center gap-2">
              <SentimentDot sentiment={row.sentiment} />
              {row.sentiment ?? "—"}
            </span>
          </Field>
          <Field label="Event">{row.eventAt ?? "—"}</Field>
          <Field label="Deadline">{row.deadline ?? "—"}</Field>
          <Field label="Meeting link">
            {link ? (
              <a href={link} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">
                {link}
              </a>
            ) : (
              "—"
            )}
          </Field>
          <Field label="Status">
            {row.status}
            {row.classifiedBy ? ` · by ${row.classifiedBy}` : ""}
            {row.confidence !== null ? ` · ${Math.round(row.confidence * 100)}% confidence` : ""}
          </Field>
          {row.lastError ? <Field label="Last error">{row.lastError}</Field> : null}
          <Field label="AI summary">{row.aiSummary ?? "—"}</Field>
        </dl>

        <section aria-label="Tags" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Tags</h3>
          <div className="flex flex-wrap gap-1.5">
            {row.tags.length === 0 ? <span className="text-sm text-muted-foreground">No tags</span> : null}
            {row.tags.map((t) => (
              <Badge key={t} variant="secondary" className="gap-1 pr-1">
                {t}
                <button
                  type="button"
                  aria-label={`Remove tag ${t}`}
                  disabled={pending}
                  onClick={() => run(() => removeTagAction(row.id, t))}
                  className="rounded-full p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <XIcon className="size-3" aria-hidden />
                </button>
              </Badge>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const name = tag.trim();
              if (!name) return;
              run(() => addTagAction(row.id, name), () => setTag(""));
            }}
          >
            <label htmlFor="new-tag" className="sr-only">
              New tag
            </label>
            <Input id="new-tag" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Add a tag…" maxLength={64} />
            <Button type="submit" variant="outline" disabled={pending || !tag.trim()}>
              Add
            </Button>
          </form>
        </section>

        <section aria-label="Body excerpt" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Body excerpt</h3>
          <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
            {row.bodyExcerpt || row.snippet || "(empty)"}
          </pre>
        </section>
      </DialogContent>
    </Dialog>
  );
}

export function EmailsTable({ rows }: { rows: EmailRow[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = rows.find((r) => r.id === selectedId) ?? null;

  return (
    <>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Received</TableHead>
              <TableHead>From</TableHead>
              <TableHead className="min-w-64">Subject</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Organization / topic</TableHead>
              <TableHead>
                <span className="sr-only">Sentiment</span>
              </TableHead>
              <TableHead>Event</TableHead>
              <TableHead>Tags</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className="cursor-pointer" onClick={() => setSelectedId(r.id)}>
                <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{r.receivedAt}</TableCell>
                <TableCell className="max-w-44 truncate text-xs">{r.fromName ?? r.fromAddress}</TableCell>
                <TableCell className="max-w-96 whitespace-normal">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedId(r.id);
                    }}
                    className="block w-full rounded-sm text-left font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {r.subject || "(no subject)"}
                  </button>
                  {r.aiSummary ? <p className="line-clamp-2 text-xs text-muted-foreground">{r.aiSummary}</p> : null}
                </TableCell>
                <TableCell>
                  {r.status === "classified" ? (
                    <CategoryBadge category={r.category} />
                  ) : (
                    <StatusBadge status={r.status} lastError={r.lastError} />
                  )}
                </TableCell>
                <TableCell className="text-xs">
                  {r.company ?? "—"}
                  {r.role ? <span className="text-muted-foreground"> · {r.role}</span> : null}
                </TableCell>
                <TableCell>
                  <SentimentDot sentiment={r.sentiment} />
                </TableCell>
                <TableCell className="text-xs whitespace-nowrap">{r.eventAt ?? "—"}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {r.tags.map((t) => (
                      <Badge key={t} variant="outline">
                        {t}
                      </Badge>
                    ))}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {selected ? <EmailDialog key={selected.id} row={selected} onClose={() => setSelectedId(null)} /> : null}
    </>
  );
}
