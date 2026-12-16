import type { Category } from "../categories";

export interface PrefilterInput {
  fromAddress: string;
  fromName?: string | null;
  subject: string;
  snippet?: string | null;
  bodyText?: string | null;
  /** Comma-separated Gmail label ids. */
  gmailLabels?: string | null;
}

export interface PrefilterResult {
  category: Extract<Category, "promotion" | "social" | "newsletter">;
  reason: string;
}

/** Strong priority signals. Anything matching these is NEVER prefiltered; Gemini decides. */
export const PRIORITY_KEYWORDS = [
  "action required",
  "urgent",
  "invoice",
  "payment due",
  "payment failed",
  "verify",
  "security alert",
  "password reset",
  "meeting",
  "invitation",
  "invited",
  "deadline",
  "reminder",
  "approval",
  "confirm",
  "confirmation",
  "receipt",
  "overdue",
  "expires",
  "rsvp",
] as const;

export const PROMO_LABELS = ["CATEGORY_PROMOTIONS"] as const;
export const SOCIAL_LABELS = ["CATEGORY_SOCIAL"] as const;

/** Domains of social networks. Only used together with NOREPLY_LOCAL_PARTS. */
export const SOCIAL_DOMAINS = [
  "facebookmail.com",
  "mail.instagram.com",
  "pinterest.com",
  "twitter.com",
  "x.com",
  "reddit.com",
  "redditmail.com",
  "quora.com",
] as const;

/** Domains of known newsletter / notification senders. Only used together with NOREPLY_LOCAL_PARTS. */
export const NEWSLETTER_DOMAINS = [
  "medium.com",
  "substack.com",
  "youtube.com",
  "spotify.com",
  "netflix.com",
  "coursera.org",
  "udemy.com",
  "producthunt.com",
  "dev.to",
] as const;

export const NOREPLY_LOCAL_PARTS = [
  "noreply",
  "no-reply",
  "no_reply",
  "donotreply",
  "do-not-reply",
  "newsletter",
  "news",
  "digest",
  "updates",
  "notifications",
  "notification",
  "hello",
] as const;

function wordRegex(words: readonly string[]): RegExp {
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  return new RegExp(`\\b(?:${escaped.join("|")})(?:s|es|d|ed|ing)?\\b`, "i");
}

const PRIORITY_RE = wordRegex(PRIORITY_KEYWORDS);

export function hasPriorityKeyword(text: string): boolean {
  return PRIORITY_RE.test(text);
}

function splitAddress(address: string): { local: string; domain: string } {
  const a = address.trim().toLowerCase();
  const at = a.lastIndexOf("@");
  return at < 0 ? { local: a, domain: "" } : { local: a.slice(0, at), domain: a.slice(at + 1) };
}

function domainMatches(domain: string, list: readonly string[]): boolean {
  return list.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/**
 * Cheap, deterministic filter run before Gemini to save quota.
 * Returns null when the email must go to the model.
 */
export function prefilter(email: PrefilterInput): PrefilterResult | null {
  const subject = email.subject ?? "";
  const { local, domain } = splitAddress(email.fromAddress ?? "");

  const text = `${subject}\n${email.snippet ?? ""}\n${(email.bodyText ?? "").slice(0, 1500)}`;
  if (hasPriorityKeyword(text)) return null;

  const labels = (email.gmailLabels ?? "").split(",").map((l) => l.trim());
  const promo = PROMO_LABELS.find((l) => labels.includes(l));
  if (promo) return { category: "promotion", reason: `gmail label ${promo}` };
  const social = SOCIAL_LABELS.find((l) => labels.includes(l));
  if (social) return { category: "social", reason: `gmail label ${social}` };

  const bulkSender = NOREPLY_LOCAL_PARTS.some((p) => local === p || local.startsWith(`${p}-`) || local.startsWith(`${p}+`));
  if (bulkSender && domainMatches(domain, SOCIAL_DOMAINS)) return { category: "social", reason: `social sender (${domain})` };
  if (bulkSender && domainMatches(domain, NEWSLETTER_DOMAINS)) return { category: "newsletter", reason: `newsletter sender (${domain})` };
  return null;
}
