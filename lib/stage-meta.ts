// Plain (non-"use client") module so both server and client components get real values.
// Importing constants from a "use client" file into a server component yields client
// references, not the objects themselves.
import type { CATEGORY_COLORS } from "./category-colors";
import type { Stage } from "./categories";

export const STAGE_LABEL: Record<Stage, string> = {
  new: "New",
  in_progress: "In progress",
  action: "Action needed",
  scheduled: "Scheduled",
  done: "Done",
  dismissed: "Dismissed",
};

/** Closest category colour for each board stage. */
export const STAGE_COLOR: Record<Stage, keyof typeof CATEGORY_COLORS> = {
  new: "important",
  in_progress: "update",
  action: "action_needed",
  scheduled: "meeting",
  done: "receipt",
  dismissed: "spam",
};
