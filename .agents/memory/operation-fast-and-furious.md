---
name: Operation Fast and Furious
description: Official AFTERBURNER 1/V5 strategy rules, bootstrap behavior, and strict trading boundaries.
---

AFTERBURNER 1 is the user-facing name for internal strategy V5. Use VOO daily closes and a 100-day simple moving average. Only completed XNYS sessions count. Two consecutive closes below their SMA100 confirm SELL: recommend selling 100% SPXL and buying 100% VOO for the next session's open. Two consecutive closes above confirm BUY: recommend selling 100% VOO and buying 100% SPXL for the next session's open. An exact SMA match breaks confirmation. A single qualifying close is pending only. Generate a signal only when the persistent strategy position changes; never place orders or alter user accounts.

For first-time setup, reconstruct the current position from sufficient validated VOO history using the same V5 rules. Initialize SPXL for a confirmed bullish state or VOO for a confirmed bearish state without a signal or notification. If history cannot establish a state, require manual initialization and show DATA UNAVAILABLE until initialized. The PIN-protected fallback sets one shared starting position and must not be offered as a way to reset an initialized strategy. The strategy position is one shared recommendation, not a claim about any user's holdings.

**Why:** The user explicitly supplied these official rules and the safe historical-bootstrap requirement.

**How to apply:** Preserve these exact rules; reject incomplete, stale, malformed, or intraday data for signal generation. Do not add filters, brokerage actions, paper-account changes, or notifications as part of the calculation engine.

**PostgreSQL date handling:** In this project, `pg` returns PostgreSQL `DATE` values as JavaScript `Date` objects at UTC midnight. Normalize those to `YYYY-MM-DD` with `toISOString().slice(0, 10)`; do not interpret them in local time.

**Why:** String-only handling erased the last processed session, which made an already initialized strategy report a history gap.

**How to apply:** Any AFTERBURNER store read of calendar-only dates must accept both the driver's `Date` result and a date string.
