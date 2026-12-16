import type { Category } from "./categories";

/**
 * Single source of truth for category colours. Class strings are written out in full so
 * Tailwind can see them; `chart` values feed the shadcn ChartContainer (light/dark).
 */
export type CategoryColor = {
  /** Badge / chip classes */
  badge: string;
  /** Solid dot / swatch */
  dot: string;
  /** Left accent border for timeline items */
  border: string;
  chart: { light: string; dark: string };
};

export const CATEGORY_COLORS: Record<Category, CategoryColor> = {
  receipt: {
    badge: "bg-green-500/15 text-green-800 dark:text-green-300",
    dot: "bg-green-600 dark:bg-green-400",
    border: "border-l-green-600 dark:border-l-green-400",
    chart: { light: "oklch(0.627 0.17 149)", dark: "oklch(0.75 0.17 152)" },
  },
  update: {
    badge: "bg-teal-500/15 text-teal-800 dark:text-teal-300",
    dot: "bg-teal-600 dark:bg-teal-400",
    border: "border-l-teal-600 dark:border-l-teal-400",
    chart: { light: "oklch(0.6 0.1 185)", dark: "oklch(0.78 0.12 182)" },
  },
  meeting: {
    badge: "bg-blue-500/15 text-blue-800 dark:text-blue-300",
    dot: "bg-blue-600 dark:bg-blue-400",
    border: "border-l-blue-600 dark:border-l-blue-400",
    chart: { light: "oklch(0.55 0.2 260)", dark: "oklch(0.72 0.14 255)" },
  },
  action_needed: {
    badge: "bg-violet-500/15 text-violet-800 dark:text-violet-300",
    dot: "bg-violet-600 dark:bg-violet-400",
    border: "border-l-violet-600 dark:border-l-violet-400",
    chart: { light: "oklch(0.55 0.22 293)", dark: "oklch(0.72 0.15 293)" },
  },
  important: {
    badge: "bg-slate-500/15 text-slate-800 dark:text-slate-300",
    dot: "bg-slate-500 dark:bg-slate-400",
    border: "border-l-slate-500 dark:border-l-slate-400",
    chart: { light: "oklch(0.554 0.04 257)", dark: "oklch(0.7 0.035 257)" },
  },
  spam: {
    badge: "bg-red-500/15 text-red-800 dark:text-red-300",
    dot: "bg-red-600 dark:bg-red-400",
    border: "border-l-red-600 dark:border-l-red-400",
    chart: { light: "oklch(0.577 0.22 27)", dark: "oklch(0.72 0.16 22)" },
  },
  social: {
    badge: "bg-amber-500/20 text-amber-900 dark:text-amber-300",
    dot: "bg-amber-500 dark:bg-amber-400",
    border: "border-l-amber-500 dark:border-l-amber-400",
    chart: { light: "oklch(0.7 0.16 70)", dark: "oklch(0.82 0.15 80)" },
  },
  newsletter: {
    badge: "bg-indigo-500/15 text-indigo-800 dark:text-indigo-300",
    dot: "bg-indigo-600 dark:bg-indigo-400",
    border: "border-l-indigo-600 dark:border-l-indigo-400",
    chart: { light: "oklch(0.51 0.23 277)", dark: "oklch(0.7 0.15 277)" },
  },
  promotion: {
    badge: "bg-gray-500/15 text-gray-700 dark:text-gray-300",
    dot: "bg-gray-400 dark:bg-gray-500",
    border: "border-l-gray-400 dark:border-l-gray-500",
    chart: { light: "oklch(0.707 0.022 261)", dark: "oklch(0.6 0.02 261)" },
  },
  other: {
    badge: "bg-gray-500/10 text-gray-600 dark:text-gray-400",
    dot: "bg-gray-300 dark:bg-gray-600",
    border: "border-l-gray-300 dark:border-l-gray-600",
    chart: { light: "oklch(0.8 0.012 261)", dark: "oklch(0.5 0.015 261)" },
  },
};

export const SENTIMENT_DOT: Record<string, string> = {
  positive: "bg-green-500",
  neutral: "bg-gray-400",
  negative: "bg-red-500",
};

/** Fallback for unclassified rows. */
export const UNCLASSIFIED_BADGE = "bg-muted text-muted-foreground";
