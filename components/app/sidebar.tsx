import { Suspense } from "react";
import { connection } from "next/server";
import { LogOutIcon, RefreshCwIcon } from "lucide-react";
import { gmailConnected } from "@/app/_lib/data";
import { syncNowAction } from "@/app/actions";
import { logoutAction } from "@/app/login/actions";
import { isLocalOrSession } from "@/lib/auth/guard";
import { Button } from "@/components/ui/button";
import { ActionButton } from "./action-button";
import { NavLinks } from "./nav-links";
import { SyncStatusPanel, SyncStatusSkeleton } from "./sync-status";
import { ThemeToggle } from "./theme";
import { Skeleton } from "@/components/ui/skeleton";

async function GmailStatus() {
  await connection();
  // The shell also renders on /login; never show account state to an unauthenticated remote visitor.
  if (!(await isLocalOrSession())) return null;
  const connected = await gmailConnected();
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
      <span
        className={`size-2 rounded-full ${connected ? "bg-green-500" : "bg-gray-400"}`}
        aria-hidden
      />
      {connected ? "Gmail connected" : "Gmail disconnected"}
    </p>
  );
}

export function Sidebar() {
  return (
    <aside className="flex shrink-0 flex-col gap-4 border-b bg-sidebar p-3 text-sidebar-foreground md:sticky md:top-0 md:h-screen md:w-56 md:border-r md:border-b-0 md:p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-base font-semibold tracking-tight">ClassyMail</p>
          <p className="text-xs text-muted-foreground">Your inbox, sorted.</p>
        </div>
        <ThemeToggle />
      </div>
      <NavLinks />
      <div className="flex flex-col gap-3 md:mt-auto">
        <Suspense fallback={<SyncStatusSkeleton />}>
          <SyncStatusPanel />
        </Suspense>
        <ActionButton action={syncNowAction} size="sm" icon={<RefreshCwIcon aria-hidden />}>
          Sync now
        </ActionButton>
        <form action={logoutAction}>
          <Button type="submit" variant="ghost" size="sm" className="w-full justify-start">
            <LogOutIcon aria-hidden /> Log out
          </Button>
        </form>
        <Suspense fallback={<Skeleton className="h-4 w-28" />}>
          <GmailStatus />
        </Suspense>
      </div>
    </aside>
  );
}
