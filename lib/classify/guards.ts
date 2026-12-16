import { hasPriorityKeyword } from "./prefilter";

export const NEEDS_REVIEW_TAG = "needs-review";

interface EmailText {
  subject?: string | null;
  snippet?: string | null;
  bodyText?: string | null;
}

/**
 * Keep a model-supplied meeting link only if it is an http(s) URL whose exact text occurs in the email
 * (case-insensitive; HTML-escaped `&amp;` is also accepted). A matching hostname alone is not enough.
 */
export function verifyMeetingLink(link: string | null, email: EmailText): string | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  } catch {
    return null;
  }
  const haystack = `${email.bodyText ?? ""}\n${email.snippet ?? ""}`.toLowerCase();
  const wanted = link.toLowerCase();
  return haystack.includes(wanted) || haystack.replaceAll("&amp;", "&").includes(wanted) ? link : null;
}

/** An email the model called "other" although it reads like priority mail may have been steered by injected text. */
export function needsReview(category: string, email: EmailText): boolean {
  if (category !== "other") return false;
  return hasPriorityKeyword(`${email.subject ?? ""}\n${email.snippet ?? ""}\n${email.bodyText ?? ""}`);
}
