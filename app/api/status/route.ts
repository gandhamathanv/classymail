import { NextResponse } from "next/server";
import { isLocalOrSession } from "@/lib/auth/guard";
import { getSyncStatus } from "@/lib/status";

export async function GET() {
  if (!(await isLocalOrSession())) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(await getSyncStatus(), { headers: { "Cache-Control": "no-store" } });
}
