import { db } from "../db";
import type { Category } from "../categories";
import { applyTags, removeTags } from "../tags";

export const categoryTag = (category: string) => category.replaceAll("_", "-");

export interface ManualCategoryResult {
  /** Category before the change (null if it had none). */
  from: string | null;
  email: { id: string; category: string | null; company: string | null; role: string | null; receivedAt: Date; applicationId: string | null };
}

/**
 * Manually set an email's category: records the user as classifier and swaps the category tag
 * (the old one is removed, the new one applied, which fires outgoing webhooks). Does NOT touch the
 * application; callers decide how to keep it in step.
 */
export async function setEmailCategory(emailId: string, category: Category, { source }: { source: "manual" } = { source: "manual" }): Promise<ManualCategoryResult> {
  const before = await db.email.findUnique({ where: { id: emailId }, select: { category: true } });
  if (!before) throw new Error("Email not found");
  const email = await db.email.update({
    where: { id: emailId },
    data: { category, classifiedBy: source, status: "classified", classifiedAt: new Date() },
    select: { id: true, category: true, company: true, role: true, receivedAt: true, applicationId: true },
  });
  if (before.category && before.category !== category) await removeTags(emailId, [categoryTag(before.category)]);
  await applyTags(emailId, [categoryTag(category)], source);
  return { from: before.category, email };
}
