import type { ChartSignal } from "@/lib/afterburnerChartModel";

/** Presentational, read-only signal shape. Extra ledger fields are optional so other strategies can reuse the renderer. */
export interface LedgerSignal extends ChartSignal {
  readonly firstQualifyingSession?: string;
  readonly firstQualifyingClose?: number;
  readonly firstQualifyingSma100?: number;
  readonly executionSession?: string;
  readonly executionAt?: string;
}

export type ChartStatus = "available" | "checking" | "stale" | "unavailable";

export interface ChartPalette {
  background: string; foreground: string; card: string; border: string; muted: string;
  mutedForeground: string; gold: string; buyColor: string; sellColor: string; secondary: string;
}

export const fmt2 = (v: number | undefined) =>
  v == null || !Number.isFinite(v) ? "--" : `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function fmtDate(value: string | undefined, short = false) {
  if (!value) return "--";
  const d = new Date(`${value}T12:00:00.000Z`);
  if (!Number.isFinite(d.getTime())) return value;
  return d.toLocaleDateString("en-US", short
    ? { month: "short", year: "2-digit", timeZone: "UTC" }
    : { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function fmtDateTime(value: string | undefined) {
  if (!value) return "--";
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return value;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York", timeZoneName: "short" });
}
