"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { revealIncomingTokenAction } from "@/app/actions";
import { CopyButton } from "./copy-button";

export function DisconnectButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="destructive"
      size="sm"
      disabled={pending}
      onClick={() => {
        if (!window.confirm("Disconnect Gmail? Synced emails are kept.")) return;
        start(async () => {
          try {
            const res = await fetch("/api/auth/google/disconnect", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            if (!res.ok) throw new Error();
            toast.success("Gmail disconnected");
            router.refresh();
          } catch {
            toast.error("Could not disconnect Gmail");
          }
        });
      }}
    >
      Disconnect
    </Button>
  );
}

/** Masked token with an on-demand reveal; also yields ready-to-copy curl examples. */
export function IncomingWebhook({ endpoint, configured }: { endpoint: string; configured: boolean }) {
  const [token, setToken] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const shown = token ?? "$INCOMING_WEBHOOK_TOKEN";
  const tagCmd = `curl -X POST ${endpoint} \\\n  -H "Authorization: Bearer ${shown}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"action":"tag","emailId":"<email id>","tags":["follow-up"]}'`;
  const syncCmd = `curl -X POST ${endpoint} \\\n  -H "Authorization: Bearer ${shown}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"action":"sync"}'`;

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Endpoint</span>
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{endpoint}</code>
        <CopyButton value={endpoint} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Bearer token</span>
        {configured ? (
          <>
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
              {token ?? "••••••••••••••••••••••••"}
            </code>
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => {
                if (token) return setToken(null);
                start(async () => setToken((await revealIncomingTokenAction()).token));
              }}
            >
              {token ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
              {token ? "Hide" : "Reveal"}
            </Button>
            {token ? <CopyButton value={token} /> : null}
          </>
        ) : (
          <span className="text-muted-foreground">Set INCOMING_WEBHOOK_TOKEN in .env</span>
        )}
      </div>
      {[
        ["Tag an email", tagCmd],
        ["Trigger a sync", syncCmd],
      ].map(([label, cmd]) => (
        <div key={label} className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium">{label}</span>
            <CopyButton value={cmd} />
          </div>
          <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">{cmd}</pre>
        </div>
      ))}
    </div>
  );
}
