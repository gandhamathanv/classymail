"use client";

import { useEffect, useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { LockIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import type { BoardCard, BoardTimelineItem } from "@/lib/applications/board";
import { STAGES, type Stage } from "@/lib/categories";
import { CATEGORY_COLORS } from "@/lib/category-colors";
import { formatDate, formatDateTimeLong, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  createCardAction,
  deleteCardAction,
  getTimelineAction,
  moveCardAction,
  setCardTagsAction,
  updateCardAction,
} from "@/app/actions";
import type { ActionResult } from "@/app/_lib/data";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CategoryBadge } from "./ui-bits";

import { STAGE_COLOR, STAGE_LABEL } from "@/lib/stage-meta";
export { STAGE_COLOR, STAGE_LABEL };

const selectClass =
  "h-7 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[&>option]:bg-popover";

function StageSelect({
  value,
  onChange,
  disabled,
  label,
  className,
}: {
  value: Stage;
  onChange: (s: Stage) => void;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as Stage)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className={cn(selectClass, className)}
    >
      {STAGES.map((s) => (
        <option key={s} value={s}>
          {STAGE_LABEL[s]}
        </option>
      ))}
    </select>
  );
}

function roundLabel(c: Pick<BoardCard, "round" | "roundName">): string | null {
  if (c.round === null && !c.roundName) return null;
  const base = c.round !== null ? `Step ${c.round}` : null;
  if (base && c.roundName) return `${base} · ${c.roundName}`;
  return base ?? c.roundName;
}

function safeHttpUrl(u: string | null): string | null {
  if (!u) return null;
  try {
    const p = new URL(u);
    return p.protocol === "http:" || p.protocol === "https:" ? p.toString() : null;
  } catch {
    return null;
  }
}

function Card({
  card,
  tz,
  now,
  onOpen,
  onMove,
}: {
  card: BoardCard;
  tz: string;
  now: string;
  onOpen: () => void;
  onMove: (stage: Stage) => void;
}) {
  const round = roundLabel(card);
  const tags = [
    ...card.manualTags.map((t) => ({ t, manual: true })),
    ...card.emailTags.filter((t) => !card.manualTags.includes(t)).map((t) => ({ t, manual: false })),
  ];
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", card.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={cn(
        "flex cursor-grab flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-sm text-card-foreground outline-none select-none hover:border-ring/60 focus-visible:ring-3 focus-visible:ring-ring/50 active:cursor-grabbing",
        card.stage === "dismissed" && "opacity-60",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-semibold">{card.company}</p>
          {card.role ? <p className="truncate text-xs text-muted-foreground">{card.role}</p> : null}
        </div>
        {card.stageSource === "manual" ? (
          <Tooltip>
            <TooltipTrigger
              render={<span className="mt-0.5 shrink-0 text-muted-foreground" aria-label="Manual stage" tabIndex={0} />}
            >
              <LockIcon className="size-3.5" aria-hidden />
            </TooltipTrigger>
            <TooltipContent>You set this stage; only newer emails can advance it</TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      {round ? (
        <Badge variant="secondary" className="max-w-full">
          <span className="truncate">{round}</span>
        </Badge>
      ) : null}

      {tags.length ? (
        <ul className="flex flex-wrap gap-1" aria-label="Tags">
          {tags.map(({ t, manual }) => (
            <li key={`${manual}-${t}`}>
              <Badge variant={manual ? "default" : "outline"} className="h-4 px-1.5 text-[0.7rem]">
                {t}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}

      {card.nextEventAt ? (
        <p className="text-xs">
          📅 {formatDateTimeLong(card.nextEventAt, tz)} · {relativeTime(card.nextEventAt, now)}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>updated {relativeTime(card.lastUpdateAt, now)}</span>
        <span aria-label={`${card.emailCount} emails`}>✉ {card.emailCount}</span>
        {card.stale ? (
          <Badge variant="ghost" className="h-4 px-1.5 text-[0.7rem] text-muted-foreground">
            No reply in 3+ weeks
          </Badge>
        ) : null}
      </div>

      <StageSelect label={`Move ${card.company} to stage`} value={card.stage} onChange={onMove} className="mt-0.5 w-full" />
    </div>
  );
}

function Column({
  stage,
  cards,
  tz,
  now,
  onOpen,
  onMove,
}: {
  stage: Stage;
  cards: BoardCard[];
  tz: string;
  now: string;
  onOpen: (id: string) => void;
  onMove: (id: string, stage: Stage) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <section
      aria-label={STAGE_LABEL[stage]}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer.getData("text/plain");
        if (id) onMove(id, stage);
      }}
      className={cn(
        "flex min-w-64 flex-col overflow-hidden rounded-lg bg-muted/40 transition-colors md:min-w-0",
        over && "bg-accent ring-2 ring-ring/50",
      )}
    >
      <div className={cn("h-1", CATEGORY_COLORS[STAGE_COLOR[stage]].dot)} aria-hidden />
      <h2 className="flex items-center justify-between px-2.5 py-2 text-sm font-medium">
        {STAGE_LABEL[stage]}
        <span className="text-xs text-muted-foreground tabular-nums">{cards.length}</span>
      </h2>
      <div className="flex min-h-24 flex-1 flex-col gap-2 p-2 pt-0">
        {cards.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-md border border-dashed py-6 text-xs text-muted-foreground">
            Drop here
          </div>
        ) : (
          cards.map((c) => (
            <Card key={c.id} card={c} tz={tz} now={now} onOpen={() => onOpen(c.id)} onMove={(s) => onMove(c.id, s)} />
          ))
        )}
      </div>
    </section>
  );
}

export function Board({ cards, tz, now, filtered }: { cards: BoardCard[]; tz: string; now: string; filtered: boolean }) {
  const [optimistic, applyMove] = useOptimistic(cards, (state, m: { id: string; stage: Stage }) =>
    state.map((c) => (c.id === m.id ? { ...c, stage: m.stage, stageSource: "manual" as const } : c)),
  );
  const [, start] = useTransition();
  const [openId, setOpenId] = useState<string | null>(null);

  function move(id: string, stage: Stage) {
    const card = cards.find((c) => c.id === id);
    if (!card || card.stage === stage) return;
    start(async () => {
      applyMove({ id, stage });
      try {
        const r = await moveCardAction(id, stage);
        if (r.ok) toast.success(r.message);
        else toast.error(r.error);
      } catch {
        toast.error("Could not move card");
      }
    });
  }

  if (cards.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center">
        <p className="text-sm font-medium">{filtered ? "No cards match these filters" : "No cards yet"}</p>
        {!filtered ? (
          <p className="max-w-md text-xs text-muted-foreground">
            No cards yet — they appear automatically as emails are classified, or add one manually.
          </p>
        ) : null}
      </div>
    );
  }

  const open = optimistic.find((c) => c.id === openId) ?? null;
  return (
    <>
      <div className="grid auto-cols-[16rem] grid-flow-col gap-3 overflow-x-auto pb-2 xl:auto-cols-auto xl:grid-flow-row xl:grid-cols-6">
        {STAGES.map((s) => (
          <Column
            key={s}
            stage={s}
            cards={optimistic.filter((c) => c.stage === s)}
            tz={tz}
            now={now}
            onOpen={setOpenId}
            onMove={move}
          />
        ))}
      </div>
      <CardSheet card={open} tz={tz} onClose={() => setOpenId(null)} onMove={move} />
    </>
  );
}

function useRun() {
  const [pending, start] = useTransition();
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
  return { pending, run };
}

function CardSheet({
  card,
  tz,
  onClose,
  onMove,
}: {
  card: BoardCard | null;
  tz: string;
  onClose: () => void;
  onMove: (id: string, stage: Stage) => void;
}) {
  return (
    <Sheet open={card !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {card ? <CardDetail key={card.id} card={card} tz={tz} onClose={onClose} onMove={onMove} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

function CardDetail({
  card,
  tz,
  onClose,
  onMove,
}: {
  card: BoardCard;
  tz: string;
  onClose: () => void;
  onMove: (id: string, stage: Stage) => void;
}) {
  const { pending, run } = useRun();
  const [company, setCompany] = useState(card.company);
  const [role, setRole] = useState(card.role);
  const [round, setRound] = useState(card.round === null ? "" : String(card.round));
  const [roundName, setRoundName] = useState(card.roundName ?? "");
  const [notes, setNotes] = useState(card.notes ?? "");
  const [tag, setTag] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [timeline, setTimeline] = useState<BoardTimelineItem[] | null>(null);
  const [timelineError, setTimelineError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getTimelineAction(card.id)
      .then((r) => {
        if (cancelled) return;
        if (r.ok) setTimeline(r.items);
        else setTimelineError(r.error);
      })
      .catch(() => !cancelled && setTimelineError("Could not load timeline"));
    return () => {
      cancelled = true;
    };
  }, [card.id]);

  const roundNum = round.trim() === "" ? null : Number(round);
  const roundInvalid = roundNum !== null && (!Number.isInteger(roundNum) || roundNum < 1 || roundNum > 20);
  const now = new Date().toISOString();

  function save() {
    if (roundInvalid) return toast.error("Step must be a whole number from 1 to 20");
    run(() =>
      updateCardAction(card.id, {
        company,
        role,
        round: roundNum,
        roundName: roundName.trim() || null,
        notes: notes.trim() || null,
      }),
    );
  }

  function addTag() {
    const t = tag.trim();
    if (!t) return;
    if (card.manualTags.includes(t)) return setTag("");
    run(() => setCardTagsAction(card.id, [t], []), () => setTag(""));
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle className="pr-8">{card.company}</SheetTitle>
        <SheetDescription>
          {card.source === "manual" ? "Added manually" : "Tracked from email"} · updated {relativeTime(card.lastUpdateAt, now)}
        </SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-4 px-4 pb-4">
        <div className="grid grid-cols-2 gap-3">
          <Labeled label="Organization">
            <Input value={company} maxLength={120} onChange={(e) => setCompany(e.target.value)} />
          </Labeled>
          <Labeled label="Topic">
            <Input value={role} maxLength={120} onChange={(e) => setRole(e.target.value)} />
          </Labeled>
          <Labeled label="Step number">
            <Input
              type="number"
              min={1}
              max={20}
              value={round}
              aria-invalid={roundInvalid || undefined}
              onChange={(e) => setRound(e.target.value)}
            />
          </Labeled>
          <Labeled label="Step name">
            <Input value={roundName} maxLength={60} onChange={(e) => setRoundName(e.target.value)} />
          </Labeled>
        </div>
        <Labeled label="Notes">
          <Textarea value={notes} maxLength={2000} rows={4} onChange={(e) => setNotes(e.target.value)} />
        </Labeled>
        <div className="flex items-center justify-between gap-2">
          <Labeled label="Stage">
            <StageSelect label="Stage" value={card.stage} onChange={(s) => onMove(card.id, s)} className="h-8" />
          </Labeled>
          <Button onClick={save} disabled={pending || !company.trim()}>
            Save
          </Button>
        </div>

        <section aria-label="Tags" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Tags</h3>
          <ul className="flex flex-wrap gap-1.5">
            {card.manualTags.map((t) => (
              <li key={`m-${t}`}>
                <Badge className="gap-1 pr-1">
                  {t}
                  <button
                    type="button"
                    aria-label={`Remove tag ${t}`}
                    disabled={pending}
                    onClick={() => run(() => setCardTagsAction(card.id, [], [t]))}
                    className="rounded-full hover:bg-primary-foreground/20"
                  >
                    <XIcon aria-hidden />
                  </button>
                </Badge>
              </li>
            ))}
            {card.emailTags
              .filter((t) => !card.manualTags.includes(t))
              .map((t) => (
                <li key={`e-${t}`}>
                  <Badge variant="outline" title="From emails (read-only)">
                    {t}
                  </Badge>
                </li>
              ))}
            {card.manualTags.length + card.emailTags.length === 0 ? (
              <li className="text-xs text-muted-foreground">No tags</li>
            ) : null}
          </ul>
          <Input
            value={tag}
            maxLength={48}
            placeholder="Add tag, press Enter"
            aria-label="Add tag"
            disabled={pending}
            onChange={(e) => setTag(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              }
            }}
          />
        </section>

        <section aria-label="Email timeline" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Timeline</h3>
          {timelineError ? (
            <p className="text-xs text-destructive">{timelineError}</p>
          ) : timeline === null ? (
            <p className="text-xs text-muted-foreground">Loading…</p>
          ) : timeline.length === 0 ? (
            <p className="text-xs text-muted-foreground">No emails linked to this card.</p>
          ) : (
            <ol className="flex flex-col gap-3 border-l pl-3">
              {timeline.map((t) => {
                const link = safeHttpUrl(t.meetingLink);
                const rl = roundLabel(t);
                return (
                  <li key={t.emailId} className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CategoryBadge category={t.category} />
                      {rl ? <Badge variant="secondary">{rl}</Badge> : null}
                      <span className="text-xs text-muted-foreground">{formatDate(t.receivedAt, tz)}</span>
                    </div>
                    <Link
                      href={`/emails?q=${encodeURIComponent(t.subject)}`}
                      className="line-clamp-2 text-xs font-medium underline-offset-2 hover:underline"
                    >
                      {t.subject || "(no subject)"}
                    </Link>
                    {t.summary ? <p className="line-clamp-3 text-xs text-muted-foreground">{t.summary}</p> : null}
                    {t.eventAt ? <p className="text-xs">📅 {formatDateTimeLong(t.eventAt, tz)}</p> : null}
                    {link ? (
                      <a
                        href={link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-fit text-xs text-primary underline underline-offset-2"
                      >
                        Join
                      </a>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <section aria-label="Danger zone" className="border-t pt-4">
          {confirmDelete ? (
            <div className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">
                Delete this card? The linked emails are kept.
              </p>
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={pending}
                  onClick={() => run(() => deleteCardAction(card.id), onClose)}
                >
                  <Trash2Icon aria-hidden /> Confirm delete
                </Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)}>
              <Trash2Icon aria-hidden /> Delete card
            </Button>
          )}
        </section>
      </div>
    </>
  );
}

export function AddCardButton() {
  const { pending, run } = useRun();
  const [open, setOpen] = useState(false);
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [stage, setStage] = useState<Stage>("new");
  const [notes, setNotes] = useState("");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    run(
      () => createCardAction({ company, role, stage, notes }),
      () => {
        setOpen(false);
        setCompany("");
        setRole("");
        setStage("new");
        setNotes("");
      },
    );
  }

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden /> Add card
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Add card</DialogTitle>
              <DialogDescription>Track an item that did not arrive by email.</DialogDescription>
            </DialogHeader>
            <Labeled label="Organization">
              <Input value={company} maxLength={120} required autoFocus onChange={(e) => setCompany(e.target.value)} />
            </Labeled>
            <Labeled label="Topic">
              <Input value={role} maxLength={120} onChange={(e) => setRole(e.target.value)} />
            </Labeled>
            <Labeled label="Stage">
              <StageSelect label="Stage" value={stage} onChange={setStage} className="h-8" />
            </Labeled>
            <Labeled label="Notes">
              <Textarea value={notes} maxLength={2000} rows={3} onChange={(e) => setNotes(e.target.value)} />
            </Labeled>
            <DialogFooter>
              <Button type="submit" disabled={pending || !company.trim()}>
                Add
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
