import { connection } from "next/server";
import { AlertTriangleIcon, CheckCircle2Icon } from "lucide-react";
import { getDb, gmailConnected, uiEnv } from "../_lib/data";
import { startPushAction, stopPushAction } from "../actions";
import { ActionButton } from "@/components/app/action-button";
import { DisconnectButton, IncomingWebhook } from "@/components/app/settings-bits";
import { DbUnavailable, PageHeader } from "@/components/app/ui-bits";
import { WebhooksPanel } from "@/components/app/webhooks-panel";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { appTimezone, formatDateTimeLong, relativeTime } from "@/lib/format";

type SP = { connected?: string | string[]; error?: string | string[] };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function SettingsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  await connection();
  const db = await getDb();
  const env = uiEnv();
  const tz = appTimezone();
  const now = new Date();

  const [connected, account, webhooks] = db
    ? await Promise.all([
        gmailConnected(),
        db.account.findFirst({ orderBy: { createdAt: "asc" } }),
        db.webhook.findMany({
          orderBy: { createdAt: "desc" },
          take: 200,
          select: { id: true, name: true, url: true, filter: true, active: true },
        }),
      ])
    : [false, null, []];

  const error = one(sp.error);
  const pushActive = Boolean(account?.watchExpiry && account.watchExpiry > now);
  const pushMissing = [!env.pubsubTopic && "GMAIL_PUBSUB_TOPIC", !env.publicUrl && "PUBLIC_URL"].filter(Boolean);

  return (
    <>
      <PageHeader title="Settings" />

      {one(sp.connected) === "1" ? (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-lg bg-green-500/15 px-3 py-2 text-sm text-green-800 dark:text-green-300">
          <CheckCircle2Icon className="size-4" aria-hidden /> Gmail connected successfully.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mb-4 flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangleIcon className="size-4 shrink-0" aria-hidden /> {error.slice(0, 300)}
        </p>
      ) : null}
      {!db ? <DbUnavailable /> : null}

      <div className="flex max-w-3xl flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Gmail</CardTitle>
            <CardDescription>
              {connected && account ? `Connected as ${account.email}` : "Not connected"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 text-sm">
            {connected && account ? (
              <>
                <p className="text-muted-foreground">
                  Last synced:{" "}
                  {account.lastSyncedAt
                    ? `${formatDateTimeLong(account.lastSyncedAt, tz)} (${relativeTime(account.lastSyncedAt, now)})`
                    : "never"}
                </p>
                <div>
                  <DisconnectButton />
                </div>
              </>
            ) : (
              <div>
                <a href="/api/auth/google/start" className={buttonVariants()}>
                  Connect Gmail
                </a>
              </div>
            )}

            <div className="flex flex-col gap-2 border-t pt-4">
              <p className="font-medium">Push notifications</p>
              <p className="text-muted-foreground">
                {pushActive && account?.watchExpiry
                  ? `Active until ${formatDateTimeLong(account.watchExpiry, tz)} (${relativeTime(account.watchExpiry, now)})`
                  : account?.watchExpiry
                    ? `Expired ${relativeTime(account.watchExpiry, now)}`
                    : "Not active"}
              </p>
              {pushMissing.length ? (
                <p className="text-xs text-muted-foreground">
                  Push needs {pushMissing.join(" and ")} in .env (a public tunnel URL and a Pub/Sub topic).
                </p>
              ) : null}
              <div className="flex gap-2">
                <ActionButton action={startPushAction} variant="outline" size="sm" disabled={!connected}>
                  {pushActive ? "Renew push" : "Start push"}
                </ActionButton>
                <ActionButton action={stopPushAction} variant="outline" size="sm" disabled={!connected || !account?.watchExpiry}>
                  Stop push
                </ActionButton>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Outgoing webhooks</CardTitle>
            <CardDescription>Notify other tools when emails are tagged.</CardDescription>
          </CardHeader>
          <CardContent>
            {db ? (
              <WebhooksPanel webhooks={webhooks} />
            ) : (
              <p className="text-sm text-muted-foreground">Unavailable until the database is configured.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Incoming webhook</CardTitle>
            <CardDescription>Let other tools tag emails or trigger a sync.</CardDescription>
          </CardHeader>
          <CardContent>
            <IncomingWebhook endpoint={`${env.appUrl}/api/webhooks/incoming`} configured={Boolean(env.incomingToken)} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>MCP</CardTitle>
            <CardDescription>Expose ClassyMail to AI assistants.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            <p>
              Run <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">npm run mcpo</code> to serve the MCP
              tools over HTTP/OpenAPI.
            </p>
            <p className="text-muted-foreground">
              Setup details are in <code className="font-mono text-xs">docs/mcp.md</code>.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Gemini</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <p>
              Model: <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{env.geminiModel}</code>
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
