/** Single source of truth for email categories, shared by classifier, UI, MCP and webhooks. */
export const CATEGORIES = [
  "important",
  "action_needed",
  "meeting",
  "update",
  "receipt",
  "spam",
  "social",
  "newsletter",
  "promotion",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_META: Record<Category, { label: string; description: string }> = {
  important: { label: "Important", description: "Personal or high-priority mail worth reading soon" },
  action_needed: { label: "Action needed", description: "Requires a reply, payment, form, approval or other task" },
  meeting: { label: "Meeting", description: "Meeting, call or event invitation or schedule change" },
  update: { label: "Updates", description: "Status changes, notifications and account activity" },
  receipt: { label: "Receipts", description: "Receipts, invoices, orders and payment confirmations" },
  spam: { label: "Spam", description: "Unwanted, suspicious or phishing mail" },
  social: { label: "Social", description: "Social network notifications and community mail" },
  newsletter: { label: "Newsletters", description: "Newsletters, digests and subscribed content" },
  promotion: { label: "Promotions", description: "Marketing, offers and advertisements" },
  other: { label: "Other", description: "Does not fit another category" },
};

/** Categories that usually deserve attention (everything except bulk/low-value mail). */
export const PRIORITY_CATEGORIES: Category[] = ["important", "action_needed", "meeting", "update", "receipt"];

export const SENTIMENTS = ["positive", "neutral", "negative"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const STAGES = ["new", "in_progress", "action", "scheduled", "done", "dismissed"] as const;
export type Stage = (typeof STAGES)[number];

/** Category → board stage (null = does not move the board). */
export const CATEGORY_TO_STAGE: Partial<Record<Category, Stage>> = {
  important: "new",
  update: "in_progress",
  action_needed: "action",
  meeting: "scheduled",
  receipt: "done",
  spam: "dismissed",
};

/** Higher rank wins when merging; done/dismissed are terminal. */
export const STAGE_RANK: Record<Stage, number> = { new: 0, in_progress: 1, action: 2, scheduled: 3, done: 4, dismissed: 4 };

export function isCategory(v: unknown): v is Category {
  return typeof v === "string" && (CATEGORIES as readonly string[]).includes(v);
}
