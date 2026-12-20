---
name: MOON 1 frozen strategy
description: Retired strategy; historical audit rules only.
---

MOON 1 is retired. Keep saved history for offline audit only.

**Why:** The user requested “Fix reliability and remove MOON 1”.

**How to apply:** Do not reintroduce live evaluation, notifications, or UI. The rules below apply only to historical audits.

MOON 1 is separate from AFTERBURNER 1: its signals, position, trade history, performance, chart, and notifications must never be populated with AFTERBURNER data. Use completed daily VOO closes for two-consecutive-close SMA100 regime changes, with only 100% SPXL or 100% VOO and execution at the next regular-session open. Do not inherit AFTERBURNER's app-defined live-feed cutoff series.

**Why:** The user specified frozen MOON 1 rules and explicitly required independent strategy tracking.

**How to apply:** Keep strategy storage and opt-in notification preferences separate; sharing generic PIN, calendar, delivery, or chart utilities does not authorize sharing strategy records. Show unexecuted next-open recommendations separately from modeled holdings and recorded fills.

Recovery interpretation: an SPXL decline of at least 8% is measured over five close-to-close intervals. During the following five sessions, a close strictly more than 1% above the highest of the previous two closing prices may trigger one BUY override while holding VOO. Each new entry into VOO resets the defensive episode. Normal confirmed regime signals take priority.

**Why:** The user explicitly selected five intervals, closing highs, and a reset on every new VOO entry.

**How to apply:** Preserve exact inclusive decline and strict breakout boundaries; do not optimize thresholds or introduce intraday signals, stops, partial allocations, or additional leverage.

Start the independent historical replay in 100% VOO.

**Why:** The user explicitly selected “Start 100% VOO and replay history.”

**How to apply:** Historical replay is a modeled baseline, not real brokerage execution or a reason to send old signal notifications.

Yahoo's historical OHLC data already incorporates splits even when yfinance uses `auto_adjust=False`; that flag leaves dividends unadjusted. Do not divide historical OHLC by split events again.

**Why:** Applying a second split adjustment manufactures price discontinuities, returns, and recovery signals.

**How to apply:** Preserve the provider OHLC denomination for close-to-close calculations and next-open replay, and disclose excluded dividends in modeled performance.

Keep drift audits independent from the production replay: derive expected signals and modeled values from an explicit OHLC snapshot, and read persisted history without writing strategy data.

**Why:** The replay implementation and its own tests can change together, hiding divergence in the records shown to users.

**How to apply:** Implement the audit oracle separately, compare saved MOON 1 fields directly, and use a read-only database transaction.
