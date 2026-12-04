import { useState } from "react";
import { Check, LoaderCircle, RefreshCw } from "lucide-react";
import "./_group.css";

type PreviewState = "normal" | "failed" | "uncertain" | "loading" | "unavailable";

const states: PreviewState[] = ["normal", "failed", "uncertain", "loading", "unavailable"];

const failedAlert = {
  title: "AFTERBURNER 1: SELL SPXL, BUY VOO",
  body: "Two completed closes below SMA100 confirmed a position change.",
  reason: "Provider rejected the push request.",
  category: "SIGNAL · POSITION_CHANGE",
};

const uncertainAlert = {
  title: "AFTERBURNER 1: DATA HEALTH",
  body: "Daily strategy data is unavailable.",
  reason: "Request timed out before a provider response was recorded.",
  category: "DATA HEALTH · DATA_UNAVAILABLE",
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

function AlertRecord({ uncertain }: { uncertain: boolean }) {
  const alert = uncertain ? uncertainAlert : failedAlert;
  const accent = uncertain ? "#FFD166" : "#FF3B3B";

  return (
    <article className="rounded-xl border border-[#555e68] bg-[#111419] p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span
          className="rounded-lg px-2 py-1 text-[9px] font-bold tracking-[0.5px]"
          style={{ color: accent, background: uncertain ? "#2A0000" : "rgba(255,59,59,.09)" }}
        >
          {uncertain ? "UNCERTAIN" : "FAILED"}
        </span>
        <span className="text-[9px] leading-[14px] text-[#a9adb2]">{alert.category}</span>
      </div>
      <h3 className="text-xs font-semibold leading-[17px] text-white">{alert.title}</h3>
      <p className="mt-1 text-[10px] leading-[14px] text-[#a9adb2]">{alert.body}</p>
      <p className="mt-2 text-[11px] font-semibold leading-4" style={{ color: accent }}>
        {uncertain
          ? "The outcome is unknown. Expo may have accepted it; this alert will not be sent again automatically."
          : "The provider reported a failure. This does not confirm whether anything appeared on the phone."}
      </p>
      <p className="mt-1 text-[10px] leading-[14px] text-[#a9adb2]">Recorded reason: {alert.reason}</p>
      <p className="mt-2 text-[9px] leading-[14px] text-[#a9adb2]">
        Created Nov 26, 2026 · Updated Nov 26, 2026 · 2 provider attempts recorded
      </p>
    </article>
  );
}

export function Current() {
  const [state, setState] = useState<PreviewState>("normal");
  const loading = state === "loading";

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
        <div className="flex flex-col gap-2.5 rounded-2xl border border-[#555e68] bg-[#1b2026] p-[15px]">
          <header className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-[11px] font-bold tracking-wide text-white">ALERT DELIVERY STATUS</h2>
              <p className="mt-1 text-[10px] leading-[14px] text-[#a9adb2]">
                Uncertain or failed alerts for this device
              </p>
            </div>
            <RefreshButton loading={loading} />
          </header>
          <p className="text-[10px] leading-[14px] text-[#a9adb2]">
            These records show what the delivery service reported—not whether an alert appeared on your phone. Ambiguous submissions are not automatically resent.
          </p>
          {loading ? (
            <div className="flex min-h-14 items-center justify-center gap-2 text-xs text-[#a9adb2]">
              {loading && <LoaderCircle className="h-4 w-4 animate-spin text-[#D6AD54]" />}
              {loading ? "Checking saved delivery records…" : "Delivery records will load after PIN verification."}
            </div>
          ) : state === "unavailable" ? (
            <p role="alert" className="text-xs leading-5 text-[#FFD166]">
              Saved delivery records could not be loaded. Use the refresh button to try again.
            </p>
          ) : state === "normal" ? (
            <div className="flex min-h-14 items-center justify-center gap-2 px-2 text-center text-xs text-[#a9adb2]">
              <Check className="h-4 w-4 shrink-0 text-[#00E5A0]" />
              No failed or uncertain alerts are currently recorded for this device.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <AlertRecord uncertain={state === "uncertain"} />
              {state === "failed" && <AlertRecord uncertain />}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
