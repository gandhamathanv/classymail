"use client";

import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { CATEGORIES, CATEGORY_META } from "@/lib/categories";
import { CATEGORY_COLORS } from "@/lib/category-colors";

const categoryConfig: ChartConfig = {
  count: { label: "Emails" },
  ...Object.fromEntries(
    CATEGORIES.map((c) => [c, { label: CATEGORY_META[c].label, theme: CATEGORY_COLORS[c].chart }]),
  ),
};

export type CategoryDatum = { category: string; count: number };

export function CategoryChart({ data }: { data: CategoryDatum[] }) {
  const rows = data.map((d) => ({
    ...d,
    label: CATEGORY_META[d.category as keyof typeof CATEGORY_META]?.label ?? d.category,
    fill: `var(--color-${d.category})`,
  }));
  return (
    <ChartContainer
      config={categoryConfig}
      className="w-full"
      style={{ height: Math.max(140, rows.length * 34 + 30) }}
      role="img"
      aria-label="Emails per category, last 30 days"
    >
      <BarChart data={rows} layout="vertical" margin={{ left: 0, right: 16 }}>
        <CartesianGrid horizontal={false} />
        <YAxis dataKey="label" type="category" tickLine={false} axisLine={false} width={100} fontSize={12} />
        <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} fontSize={12} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent hideLabel nameKey="category" />} />
        <Bar dataKey="count" radius={4} />
      </BarChart>
    </ChartContainer>
  );
}

const dailyConfig = {
  priority: { label: "Priority", theme: CATEGORY_COLORS.meeting.chart },
  other: { label: "Other", theme: CATEGORY_COLORS.other.chart },
} satisfies ChartConfig;

export type DailyDatum = { day: string; priority: number; other: number };

export function DailyChart({ data }: { data: DailyDatum[] }) {
  return (
    <ChartContainer
      config={dailyConfig}
      className="h-56 w-full"
      role="img"
      aria-label="Emails per day, last 14 days"
    >
      <BarChart data={data} margin={{ left: 0, right: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} fontSize={12} interval="preserveStartEnd" minTickGap={16} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={28} fontSize={12} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="priority" stackId="a" fill="var(--color-priority)" />
        <Bar dataKey="other" stackId="a" fill="var(--color-other)" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}

const geminiConfig = {
  used: { label: "Requests", theme: CATEGORY_COLORS.meeting.chart },
} satisfies ChartConfig;

export type GeminiDailyDatum = { day: string; used: number };

/** Gemini requests per day with the configured daily limit as a dashed reference line. */
export function GeminiDailyChart({ data, limit }: { data: GeminiDailyDatum[]; limit: number }) {
  return (
    <ChartContainer config={geminiConfig} className="h-48 w-full" role="img" aria-label={`Gemini requests per day, last 7 days; daily limit ${limit}`}>
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} fontSize={12} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} fontSize={12} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ReferenceLine
          y={limit}
          ifOverflow="extendDomain"
          stroke="var(--destructive)"
          strokeDasharray="4 4"
          label={{ value: `limit ${limit}`, position: "insideTopRight", fontSize: 11, fill: "var(--muted-foreground)" }}
        />
        <Bar dataKey="used" fill="var(--color-used)" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}
