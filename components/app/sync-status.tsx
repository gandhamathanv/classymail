import { connection } from "next/server";
import { isLocalOrSession } from "@/lib/auth/guard";
import { getSyncStatus } from "@/lib/status";
import { Skeleton } from "@/components/ui/skeleton";
import { SyncStatusLive } from "./sync-status-live";

/** Server-rendered initial state; SyncStatusLive keeps it fresh. Hidden from unauthorized visitors. */
export async function SyncStatusPanel() {
  await connection();
  // The shell also renders on /login; never show mailbox state to an unauthenticated remote visitor.
  if (!(await isLocalOrSession())) return null;
  return <SyncStatusLive initial={await getSyncStatus()} />;
}

export function SyncStatusSkeleton() {
  return <Skeleton className="h-40 w-full" />;
}
