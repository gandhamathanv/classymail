import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "./generated/prisma/client";
import "dotenv/config";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function create(): PrismaClient {
  // Read DATABASE_URL directly (not via the validated env) so the DB works before
  // Google/Gemini keys are configured — pages, MCP read tools and tests depend on that.
  const url = (process.env.DATABASE_URL || "file:./dev.db").replace(/^file:/, "");
  const adapter = new PrismaBetterSqlite3({ url });
  return new PrismaClient({ adapter });
}

/** Shared Prisma client (reused across Next.js hot reloads, the worker and the MCP server). */
export const db: PrismaClient = globalForPrisma.prisma ?? create();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;

export type { Email, Application, Tag, Webhook, DailySummary, Account } from "./generated/prisma/client";
