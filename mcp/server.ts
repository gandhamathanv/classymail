/**
 * ClassyMail MCP server (stdio). stdout is the protocol channel: log to stderr only.
 * Run: npm run mcp   |   claude mcp add classymail -- npx tsx <abs path>/mcp/server.ts
 */
import path from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CATEGORIES, SENTIMENTS, STAGES } from "../lib/categories";
import type { PrismaClient } from "../lib/generated/prisma/client";
import * as q from "./queries";

// Resolve the project root from this file so dotenv / the SQLite path work from any cwd (e.g. mcpo).
const ROOT = path.resolve(__dirname, "..");
process.chdir(ROOT);

// Never write to stdout from libraries.
console.log = (...args: unknown[]) => console.error(...args);

const dateInput = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "must be an ISO date (YYYY-MM-DD) or datetime")
  .transform((s) => new Date(s));
const limit = z.number().int().min(1).max(q.MAX_LIMIT).default(20);

let dbPromise: Promise<PrismaClient> | undefined;
function getDb(): Promise<PrismaClient> {
  dbPromise ??= import("../lib/db").then((m) => m.db);
  return dbPromise;
}
// Read directly so a missing GOOGLE_*/GEMINI_* key never breaks read-only tools.
const timeZone = () => process.env.APP_TIMEZONE || "UTC";

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

function ok(data: unknown): ToolResult {
  const structured = Array.isArray(data) ? { count: data.length, items: data } : (data as Record<string, unknown>);
  return { content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured };
}

function fail(e: unknown): ToolResult {
  const message = e instanceof Error ? e.message : String(e);
  console.error("[mcp] tool error:", e);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/** Wraps a handler so thrown errors become isError results instead of crashing the process. */
function safe<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return ok(await fn(args));
    } catch (e) {
      return fail(e);
    }
  };
}

const server = new McpServer({ name: "classymail", version: "0.1.0" });

server.registerTool(
  "search_emails",
  {
    title: "Search emails",
    description:
      "Search classified emails. `query` matches subject, snippet, organization and topic. Newest first. Max 50 results.",
    inputSchema: {
      query: z.string().optional(),
      category: z.enum(CATEGORIES).optional(),
      tag: z.string().optional(),
      sentiment: z.enum(SENTIMENTS).optional(),
      from: z.string().optional().describe("Sender name or address substring"),
      since: dateInput.optional().describe("Received on/after (ISO date or datetime)"),
      until: dateInput.optional().describe("Received on/before (ISO date or datetime)"),
      limit,
    },
  },
  safe(async (a) => q.searchEmails(await getDb(), a)),
);

server.registerTool(
  "get_email",
  {
    title: "Get email",
    description: "Full details of one email, including a body excerpt (max 3000 chars).",
    inputSchema: { id: z.string().min(1) },
  },
  safe(async ({ id }) => {
    const email = await q.getEmail(await getDb(), id);
    if (!email) throw new Error(`Email not found: ${id}`);
    return email;
  }),
);

server.registerTool(
  "list_cards",
  {
    title: "List board cards",
    description: "Board cards (emails grouped by organization and topic) with latest email subject and next event time.",
    inputSchema: { stage: z.enum(STAGES).optional(), company: z.string().optional(), limit },
  },
  safe(async (a) => q.listCards(await getDb(), a)),
);

server.registerTool(
  "upcoming_events",
  {
    title: "Upcoming meetings and events",
    description: "Meetings and action items with an event time in the next N days, soonest first (times also in APP_TIMEZONE).",
    inputSchema: { days: z.number().int().min(1).max(365).default(7) },
  },
  safe(async (a) => q.upcomingEvents(await getDb(), a, timeZone())),
);

server.registerTool(
  "get_daily_summary",
  {
    title: "Daily summary",
    description: "Stored daily summary (markdown + stats). Generated only if missing or regenerate=true.",
    inputSchema: {
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD").optional(),
      regenerate: z.boolean().default(false),
    },
  },
  safe(async (a) => {
    const { generateDailySummary } = await import("../lib/summary/daily");
    return q.getDailySummary(await getDb(), a, timeZone(), (d) => generateDailySummary(d));
  }),
);

server.registerTool(
  "tag_email",
  {
    title: "Tag email",
    description: "Add tags to an email (or remove them with remove=true). Adding fires outgoing webhooks.",
    inputSchema: {
      emailId: z.string().min(1),
      tags: z.array(z.string().min(1)).min(1).max(20),
      remove: z.boolean().default(false),
    },
  },
  safe(async ({ emailId, tags, remove }) => {
    const db = await getDb();
    const email = await db.email.findUnique({ where: { id: emailId }, select: { id: true } });
    if (!email) throw new Error(`Email not found: ${emailId}`);
    const { applyTags, removeTags } = await import("../lib/tags");
    if (remove) {
      await removeTags(emailId, tags);
      return { emailId, removed: tags.map((t) => t.trim().toLowerCase()) };
    }
    return { emailId, added: await applyTags(emailId, tags, "manual") };
  }),
);

server.registerTool(
  "sync_now",
  { title: "Sync now", description: "Fetch new Gmail messages and classify pending ones.", inputSchema: {} },
  safe(async () => (await import("../lib/jobs")).runSyncAndClassify("mcp")),
);

server.registerTool(
  "inbox_stats",
  {
    title: "Inbox stats",
    description:
      "Counts per category and board stage over the last N days, plus priorityRate = priority-category emails / all emails.",
    inputSchema: { days: z.number().int().min(1).max(3650).default(30) },
  },
  safe(async (a) => q.inboxStats(await getDb(), a)),
);

async function main() {
  await server.connect(new StdioServerTransport());
  console.error(`[mcp] classymail server ready (root: ${ROOT})`);
}

main().catch((e) => {
  console.error("[mcp] fatal:", e);
  process.exit(1);
});
