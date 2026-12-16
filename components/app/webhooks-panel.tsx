"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PencilIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CopyButton } from "./copy-button";

export type WebhookItem = { id: string; name: string; url: string; filter: string; active: boolean };

type Delivery = {
  id: string;
  event: string;
  status: string;
  responseCode: number | null;
  attempts: number;
  error: string | null;
  createdAt: string;
};

const FILTER_HINT =
  "Comma-separated tags or categories — e.g. action-needed, meeting, receipt, spam, newsletter — or * for everything.";

async function api<T = unknown>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

const errorOf = (d: unknown, fallback: string) =>
  d && typeof d === "object" && "error" in d && typeof (d as { error: unknown }).error === "string"
    ? (d as { error: string }).error
    : fallback;

function WebhookDialog({
  initial,
  onClose,
  onSecret,
}: {
  initial: WebhookItem | null;
  onClose: () => void;
  onSecret: (secret: string) => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [filter, setFilter] = useState(initial?.filter ?? "*");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      try {
        const body = JSON.stringify({ name: name.trim(), url: url.trim(), filter: filter.trim() || "*" });
        if (initial) {
          const r = await api(`/api/webhooks/${initial.id}`, { method: "PATCH", body });
          if (!r.ok) return void toast.error(errorOf(r.data, "Could not update webhook"));
          toast.success("Webhook updated");
        } else {
          const r = await api<{ secret?: string }>("/api/webhooks", { method: "POST", body });
          if (!r.ok) return void toast.error(errorOf(r.data, "Could not create webhook"));
          if (r.data.secret) onSecret(r.data.secret);
        }
        onClose();
        router.refresh();
      } catch {
        toast.error("Request failed");
      }
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{initial ? "Edit webhook" : "Add webhook"}</DialogTitle>
          <DialogDescription>Receives a signed POST when a matching tag is applied to an email.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="wh-name" className="text-sm font-medium">
              Name
            </label>
            <Input id="wh-name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="wh-url" className="text-sm font-medium">
              URL
            </label>
            <Input
              id="wh-url"
              required
              type="url"
              placeholder="https://example.com/hook"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="wh-filter" className="text-sm font-medium">
              Filter
            </label>
            <Input
              id="wh-filter"
              required
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-describedby="wh-filter-hint"
            />
            <p id="wh-filter-hint" className="text-xs text-muted-foreground">
              {FILTER_HINT}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {initial ? "Save" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Deliveries({ id }: { id: string }) {
  const [items, setItems] = useState<Delivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (items) return;
    try {
      const r = await api<{ deliveries?: Delivery[] }>(`/api/webhooks/${id}/deliveries`);
      if (!r.ok) setError(errorOf(r.data, "Could not load deliveries"));
      else setItems(r.data.deliveries ?? []);
    } catch {
      setError("Could not load deliveries");
    }
  }

  return (
    <details
      className="mt-2"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open) void load();
      }}
    >
      <summary className="cursor-pointer rounded-sm text-xs text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        Recent deliveries
      </summary>
      <div className="mt-2 text-xs">
        {error ? <p className="text-destructive">{error}</p> : null}
        {!error && items === null ? <p className="text-muted-foreground">Loading…</p> : null}
        {items && items.length === 0 ? <p className="text-muted-foreground">No deliveries yet.</p> : null}
        {items && items.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {items.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2 rounded border px-2 py-1">
                <Badge variant={d.status === "success" ? "secondary" : "destructive"}>{d.status}</Badge>
                <span>{d.event}</span>
                {d.responseCode ? <span className="text-muted-foreground">HTTP {d.responseCode}</span> : null}
                <span className="text-muted-foreground">
                  {d.attempts} attempt{d.attempts === 1 ? "" : "s"}
                </span>
                <time className="ml-auto text-muted-foreground" dateTime={d.createdAt}>
                  {new Date(d.createdAt).toLocaleString()}
                </time>
                {d.error ? <span className="w-full break-words text-destructive">{d.error}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}

export function WebhooksPanel({ webhooks }: { webhooks: WebhookItem[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [dialog, setDialog] = useState<{ initial: WebhookItem | null } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  function run(fn: () => Promise<void>) {
    start(async () => {
      try {
        await fn();
      } catch {
        toast.error("Request failed");
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Signed HTTP callbacks (HMAC-SHA256) for tagged emails.</p>
        <Button size="sm" onClick={() => setDialog({ initial: null })}>
          <PlusIcon aria-hidden />
          Add webhook
        </Button>
      </div>

      {webhooks.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          No outgoing webhooks yet.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {webhooks.map((w) => (
            <li key={w.id} className="rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{w.name}</span>
                <Badge variant={w.active ? "secondary" : "outline"}>{w.active ? "Active" : "Paused"}</Badge>
                <div className="ml-auto flex flex-wrap gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        const r = await api<{ status?: string; responseCode?: number | null; error?: string | null }>(
                          `/api/webhooks/${w.id}/test`,
                          { method: "POST" },
                        );
                        if (r.data.status === "success") toast.success(`Test delivered (HTTP ${r.data.responseCode ?? "ok"})`);
                        else toast.error(r.data.error ?? errorOf(r.data, "Test delivery failed"));
                        router.refresh();
                      })
                    }
                  >
                    <PlayIcon aria-hidden />
                    Test
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        const r = await api(`/api/webhooks/${w.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ active: !w.active }),
                        });
                        if (!r.ok) toast.error(errorOf(r.data, "Could not update webhook"));
                        router.refresh();
                      })
                    }
                  >
                    {w.active ? "Pause" : "Resume"}
                  </Button>
                  <Button size="icon-xs" variant="outline" aria-label={`Edit ${w.name}`} onClick={() => setDialog({ initial: w })}>
                    <PencilIcon aria-hidden />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="destructive"
                    aria-label={`Delete ${w.name}`}
                    disabled={pending}
                    onClick={() => {
                      if (!window.confirm(`Delete webhook "${w.name}" and its delivery history?`)) return;
                      run(async () => {
                        const r = await api(`/api/webhooks/${w.id}`, { method: "DELETE" });
                        if (!r.ok) toast.error(errorOf(r.data, "Could not delete webhook"));
                        else toast.success("Webhook deleted");
                        router.refresh();
                      });
                    }}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              </div>
              <p className="mt-1 font-mono text-xs break-all text-muted-foreground">{w.url}</p>
              <p className="text-xs text-muted-foreground">
                Filter: <code className="font-mono">{w.filter}</code>
              </p>
              <Deliveries id={w.id} />
            </li>
          ))}
        </ul>
      )}

      {dialog ? (
        <WebhookDialog
          initial={dialog.initial}
          onClose={() => setDialog(null)}
          onSecret={(s) => setSecret(s)}
        />
      ) : null}

      <Dialog open={secret !== null} onOpenChange={(o) => !o && setSecret(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Signing secret</DialogTitle>
            <DialogDescription>
              Copy this secret now. It is shown only once and cannot be retrieved later.
            </DialogDescription>
          </DialogHeader>
          <code className="rounded-md bg-muted p-3 font-mono text-xs break-all select-all">{secret}</code>
          <DialogFooter>
            {secret ? <CopyButton value={secret} label="Copy secret" /> : null}
            <Button onClick={() => setSecret(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
