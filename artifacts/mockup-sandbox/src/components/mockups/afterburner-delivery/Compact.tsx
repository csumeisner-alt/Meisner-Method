import { useState } from "react";
import { AlertTriangle, Check, LoaderCircle, RefreshCw } from "lucide-react";
import "./_group.css";

type PreviewState = "normal" | "failed" | "uncertain" | "loading" | "unavailable";

const states: PreviewState[] = ["normal", "failed", "uncertain", "loading", "unavailable"];

const alerts = {
  failed: {
    title: "AFTERBURNER 1: SELL SPXL, BUY VOO",
    body: "Two completed closes below SMA100 confirmed a position change.",
    reason: "Provider rejected the push request.",
    category: "SIGNAL · POSITION_CHANGE",
  },
  uncertain: {
    title: "AFTERBURNER 1: DATA HEALTH",
    body: "Daily strategy data is unavailable.",
    reason: "Request timed out before a provider response was recorded.",
    category: "DATA HEALTH · DATA_UNAVAILABLE",
  },
};

function RefreshButton({ loading = false }: { loading?: boolean }) {
  return (
    <button
      type="button"
      aria-label="Refresh alert delivery status"
      aria-disabled={loading}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#555e68] text-[#D6AD54] disabled:opacity-70"
      disabled={loading}
    >
      {loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
    </button>
  );
}

export function Compact() {
  const [state, setState] = useState<PreviewState>("normal");
  const loading = state === "loading";
  const issue = state === "failed" || state === "uncertain" ? alerts[state] : null;
  const uncertain = state === "uncertain";
  const accent = uncertain ? "#FFD166" : "#FF3B3B";

  return (
    <main className="afterburner-delivery-preview flex items-center justify-center p-4">
      <section className="w-full max-w-[420px]">
        <div className="mb-3 flex flex-wrap gap-1.5" aria-label="Preview delivery status state">
          {states.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={state === option}
              onClick={() => setState(option)}
              className={`rounded-full border px-2.5 py-1 text-[10px] capitalize ${
                state === option
                  ? "border-[#D6AD54] bg-[#241d0d] text-[#FFD166]"
                  : "border-[#555e68] text-[#a9adb2]"
              }`}
            >
              {option}
            </button>
          ))}
        </div>
        <section
          aria-label="Alert delivery status"
          className="flex flex-col gap-2.5 rounded-2xl border border-[#555e68] bg-[#1b2026] p-3"
        >
          <header className="flex items-center justify-between gap-3">
            <h2 className="text-[11px] font-bold tracking-wide text-white">ALERT DELIVERY STATUS</h2>
            <RefreshButton loading={loading} />
          </header>
          {state === "normal" ? (
            <div
              role="status"
              className="flex min-h-10 items-center gap-2 rounded-xl border border-[#00E5A0]/25 bg-[#001A12] px-3 py-2 text-xs font-semibold text-[#00E5A0]"
            >
              <Check className="h-4 w-4 shrink-0" aria-hidden />
              Everything is working normally
            </div>
          ) : loading ? (
            <div role="status" className="flex min-h-10 items-center gap-2 px-1 text-xs text-[#a9adb2]">
              <LoaderCircle className="h-4 w-4 animate-spin text-[#D6AD54]" />
              Checking saved delivery records…
            </div>
          ) : state === "unavailable" ? (
            <div role="alert" className="flex items-start gap-2 text-xs leading-[18px] text-[#FFD166]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>Saved delivery records could not be loaded. Use refresh to try again.</span>
            </div>
          ) : issue ? (
            <article className="flex flex-col gap-1.5 border-t border-[#555e68] pt-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="rounded-lg px-2 py-1 text-[9px] font-bold tracking-[0.5px]"
                  style={{ color: accent, background: uncertain ? "#2A0000" : "rgba(255,59,59,.09)" }}
                >
                  {uncertain ? "UNCERTAIN" : "FAILED"}
                </span>
                <span className="text-[9px] leading-[14px] text-[#a9adb2]">{issue.category}</span>
              </div>
              <h3 className="text-xs font-semibold leading-[17px] text-white">{issue.title}</h3>
              <p className="text-[10px] leading-[14px] text-[#a9adb2]">{issue.body}</p>
              <p className="text-[11px] font-semibold leading-4" style={{ color: accent }}>
                {uncertain
                  ? "The outcome is unknown. Expo may have accepted it; this alert will not be sent again automatically."
                  : "The provider reported a failure. This does not confirm whether anything appeared on the phone."}
              </p>
              <p className="text-[10px] leading-[14px] text-[#a9adb2]">Recorded reason: {issue.reason}</p>
              <p className="text-[9px] leading-[14px] text-[#a9adb2]">
                Nov 26, 2026 · 2 provider attempts recorded
              </p>
              <p className="border-t border-[#555e68] pt-1.5 text-[9px] leading-[14px] text-[#a9adb2]">
                Delivery-service status does not confirm an alert appeared on your phone.
              </p>
            </article>
          ) : null}
        </section>
      </section>
    </main>
  );
}
