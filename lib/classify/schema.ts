import { z } from "zod";
import { CATEGORIES, SENTIMENTS } from "../categories";

export const MAX_SUMMARY_CHARS = 160;
export const MAX_TAGS = 5;

export const MAX_NAME_CHARS = 120;
export const MAX_ROUND_NAME_CHARS = 60;
export const MAX_ROUND = 20;

/** Truncate (never reject) overlong strings; leave anything else for the inner schema to judge. */
const truncated = (max: number) => (v: unknown) => (typeof v === "string" && v.length > max ? v.slice(0, max) : v);

/** Replace control characters/newlines with spaces, collapse whitespace and trim, then truncate. */
const cleanName = (max: number) => (v: unknown) =>
  typeof v === "string" ? truncated(max)(v.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim()) : v;

/** Only http(s) URLs survive; anything else (javascript:, data:, garbage) becomes null instead of failing the result. */
function httpUrlOrNull(v: unknown): unknown {
  if (typeof v !== "string") return null;
  try {
    const p = new URL(v.trim()).protocol;
    return p === "http:" || p === "https:" ? v.trim() : null;
  } catch {
    return null;
  }
}

/** A round number must be an integer in 1..MAX_ROUND; anything else becomes null instead of failing the result. */
function roundOrNull(v: unknown): unknown {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_ROUND ? v : null;
}

/** Like cleanName, but an empty result becomes null. */
const cleanRoundName = (v: unknown) => {
  const c = cleanName(MAX_ROUND_NAME_CHARS)(v);
  return c === "" ? null : c;
};

const isoWithOffset = z.string().datetime({ offset: true });

export const classificationResultSchema = z.object({
  id: z.string().min(1),
  category: z.enum(CATEGORIES),
  company: z.preprocess(cleanName(MAX_NAME_CHARS), z.string().nullable()),
  role: z.preprocess(cleanName(MAX_NAME_CHARS), z.string().nullable()),
  sentiment: z.enum(SENTIMENTS),
  eventAt: isoWithOffset.nullable(),
  deadline: isoWithOffset.nullable(),
  meetingLink: z.preprocess(httpUrlOrNull, z.string().nullable()),
  round: z.preprocess(roundOrNull, z.number().int().min(1).max(MAX_ROUND).nullable()),
  roundName: z.preprocess(cleanRoundName, z.string().nullable()),
  summary: z.string().max(MAX_SUMMARY_CHARS),
  confidence: z.number().min(0).max(1),
  tags: z.array(z.string()).max(MAX_TAGS),
});
export type ClassificationResult = z.infer<typeof classificationResultSchema>;

export const batchResponseSchema = z.object({ results: z.array(z.unknown()) });

export interface ParsedBatch {
  /** Valid results whose id is in the requested set (first occurrence wins). */
  results: ClassificationResult[];
  /** Ids from the request with no valid result. */
  missingIds: string[];
  /** Human-readable problems (invalid entries, unknown ids). */
  problems: string[];
}

/** Cap lengths the model may overshoot so one long summary doesn't discard an otherwise good result. */
function clampLengths(item: unknown): unknown {
  if (!item || typeof item !== "object") return item;
  const o = { ...(item as Record<string, unknown>) };
  if (typeof o.summary === "string" && o.summary.length > MAX_SUMMARY_CHARS) o.summary = o.summary.slice(0, MAX_SUMMARY_CHARS - 1) + "…";
  if (Array.isArray(o.tags)) o.tags = o.tags.slice(0, MAX_TAGS);
  return o;
}

/** Validate a raw (already JSON.parsed) batch response against the requested ids. Throws if the envelope is malformed. */
export function parseBatchResponse(raw: unknown, requestedIds: readonly string[]): ParsedBatch {
  const envelope = batchResponseSchema.parse(raw);
  const wanted = new Set(requestedIds);
  const seen = new Set<string>();
  const results: ClassificationResult[] = [];
  const problems: string[] = [];

  for (const item of envelope.results) {
    const parsed = classificationResultSchema.safeParse(clampLengths(item));
    if (!parsed.success) {
      const id = (item as { id?: unknown } | null)?.id;
      problems.push(`invalid result${typeof id === "string" ? ` for ${id}` : ""}: ${parsed.error.issues[0]?.message ?? "unknown"}`);
      continue;
    }
    if (!wanted.has(parsed.data.id)) {
      problems.push(`unknown id ${parsed.data.id}`);
      continue;
    }
    if (seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    results.push(parsed.data);
  }
  return { results, missingIds: requestedIds.filter((id) => !seen.has(id)), problems };
}

/** Minimal OpenAPI-subset node accepted by Gemini's `responseSchema` (lowercase types are accepted by the API). */
export interface GeminiSchemaNode {
  type: "string" | "number" | "object" | "array";
  description?: string;
  nullable?: boolean;
  enum?: string[];
  items?: GeminiSchemaNode;
  properties?: Record<string, GeminiSchemaNode>;
  required?: string[];
  maxItems?: string;
  minimum?: number;
  maximum?: number;
}

const str = (description: string, nullable = false): GeminiSchemaNode => ({ type: "string", description, ...(nullable ? { nullable } : {}) });

const resultProperties: Record<string, GeminiSchemaNode> = {
  id: str("The exact email id given in the input"),
  category: { type: "string", enum: [...CATEGORIES], description: "Best matching category" },
  company: str("Organization the email is from or about, or null", true),
  role: str("Specific topic, project, order or ticket, or null", true),
  sentiment: { type: "string", enum: [...SENTIMENTS] },
  eventAt: str("Meeting/event start time as ISO 8601 with UTC offset, or null", true),
  deadline: str("Deadline to act as ISO 8601 with UTC offset, or null", true),
  meetingLink: str("Meeting or call URL, or null", true),
  round: { type: "number", nullable: true, description: `Sequence number (integer 1-${MAX_ROUND}) for numbered multi-step threads, only if stated or clearly implied, else null` },
  roundName: str(`Short human label such as "Reminder 2" or "Step 3 of 5", at most ${MAX_ROUND_NAME_CHARS} characters, or null`, true),
  summary: str(`One-line summary, at most ${MAX_SUMMARY_CHARS} characters`),
  confidence: { type: "number", minimum: 0, maximum: 1 },
  tags: { type: "array", items: { type: "string" }, maxItems: String(MAX_TAGS), description: "Short kebab-case labels" },
};

export const geminiResponseSchema: GeminiSchemaNode = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: { type: "object", properties: resultProperties, required: Object.keys(resultProperties) },
    },
  },
  required: ["results"],
};
