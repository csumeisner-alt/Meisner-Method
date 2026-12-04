---
name: Operation Fast and Furious
description: Official AFTERBURNER 1/V5 strategy rules, bootstrap behavior, and strict trading boundaries.
---

AFTERBURNER 1 is the user-facing name for internal strategy V5. Use VOO daily closes and a 100-day simple moving average. Only completed XNYS core sessions count. Two consecutive closes below their SMA100 confirm SELL: recommend selling 100% SPXL and buying 100% VOO for the next XNYS core open at 9:30 a.m. ET. Two consecutive closes above confirm BUY: recommend selling 100% VOO and buying 100% SPXL for that next core open. An exact SMA match breaks confirmation. A single qualifying close is pending only. Generate a signal only when the persistent strategy position changes; never place orders or alter user accounts.

**User-defined close rule supersedes official-close publication:** "Whatever that price is at 3pm central time will be considered the closing price regardless of what yahoo publishes." Use the existing VOO live feed, not a paid replacement source or Yahoo's published daily close.

**Why:** The user explicitly corrected repeated misunderstandings: waiting for Yahoo's daily bar defeats the strategy's availability requirement.

**How to apply:** Freeze the pre-cutover historical daily baseline; append immutable app-defined 3pm America/Chicago prices on trading days and use the same saved series for SMA100, confirmation, chart, and notifications. A timestamped final regular-session minute can recover a missed timer; label that provenance. Never substitute a later after-hours price, revise a saved cutoff from a daily bar, or claim an uncaptured price exists. On early-close days retain the regular-session last quote at the requested 3pm cutoff. Historical audit records remain untouched.

**23/5 trading boundary:** The user chose to keep confirmed signals targeted at the 9:30 a.m. ET core open. Overnight sessions do not add strategy observations or change the recommendation target.

**Why:** The user explicitly selected the core open rather than the new 9:00 p.m. ET overnight open.

**How to apply:** Keep the strategy calendar on XNYS core sessions, capture one 3:00 p.m. Central value per core-session date, and retain next-core-open timing. Do not consume overnight quotes as extra closes or signal checks.

For first-time setup, reconstruct the current position from sufficient validated VOO history using the same V5 rules. Initialize SPXL for a confirmed bullish state or VOO for a confirmed bearish state without a signal or notification. If history cannot establish a state, require manual initialization and show DATA UNAVAILABLE until initialized. The PIN-protected fallback sets one shared starting position and must not be offered as a way to reset an initialized strategy. The strategy position is one shared recommendation, not a claim about any user's holdings.

For historical AFTERBURNER 1 audits, use the user's explicit reconstruction convention: replay available VOO daily history chronologically after the 100-close warm-up; the first two consecutive closes above SMA100 silently establish SPXL, while the first two below silently establish VOO. This is not a claim about the original V5 backtest's undocumented starting holding. The official reference audit period is inclusive: 2013-04-18 through 2026-12-01.

**Why:** The user explicitly supplied these official rules and the safe historical-bootstrap requirement.

**How to apply:** Preserve the SMA/confirmation/position rules. Only the specifically requested 3pm cutoff quote becomes a new daily observation; other intraday, malformed, or missing data cannot generate signals. Do not add brokerage actions or paper-account changes.

**Last-known position display:** Always show the persisted strategy position when one exists, even while daily data is stale or unavailable. Label it as the last saved position, include the session it was processed through, and state that it is not a current recommendation unless freshness is confirmed.

**Why:** The user requires the strategy position to remain visible through data interruptions without implying stale information is current.

**How to apply:** Keep last-known position separate from `currentPosition`; never derive or refresh it from a live quote. Keep freshness warnings prominent.

**Why:** The user specified a reproducible, non-arbitrary initialization convention for historical replay and clarified that it must not be misrepresented as the original backtest methodology.

**How to apply:** Use the first confirmed regime only as a silent baseline; compare and report subsequent transitions, and filter the historical signal audit to the specified reference period.

**PostgreSQL date handling:** In this project, `pg` returns PostgreSQL `DATE` values as JavaScript `Date` objects at UTC midnight. Normalize those to `YYYY-MM-DD` with `toISOString().slice(0, 10)`; do not interpret them in local time.

**Why:** String-only handling erased the last processed session, which made an already initialized strategy report a history gap.

**How to apply:** Any AFTERBURNER store read of calendar-only dates must accept both the driver's `Date` result and a date string.

**Signal history ledger:** AFTERBURNER signal history is append-only. It was seeded from the 89 independently reconciled Stage 2 audit records (labeled as reconstructed historical audit records, not live notifications or executed trades). Live worker signals append to the same ledger with their real creation time and source; duplicates are blocked per strategy and confirmation session. Never update or delete ledger rows.

**Why:** The user chose this ledger approach for the Stage 3 dashboard and required original audit values to stay unchanged.

**How to apply:** Do not add startup DDL or force schema pushes for this table; the dev schema push showed an interactive destructive warning and was intentionally not forced.

**Notification identity and delivery limits:** AFTERBURNER alerts are opt-in per anonymous installation, with separate signal and data-health categories. Reconstructed audit records and initialization must never generate signal alerts. Preserve at-most-once dispatch after ambiguous provider acceptance: retain unknown outcomes for review rather than automatically resending.

**Why:** The user requires no duplicate transition alerts and no historical/bootstrap notifications. Expo cannot guarantee exactly-once delivery when the request response is lost; a stable collapse ID is not a provider idempotency guarantee.

**How to apply:** Retry definitive transient non-delivery, preserve unresolved outcomes, and disclose that an accepted push receipt does not prove display on a phone. Do not silently change to at-least-once retries.

**Ingress trust for the shared PIN:** Do not guess trusted reverse-proxy ranges
or trust the leftmost forwarding header to identify a caller.

**Why:** Replit's documentation did not establish a client-IP forwarding
contract or stable proxy ranges during the security review. A caller-controlled
address would restore the PIN-rotation bypass; conservatively grouping proxy
traffic can instead cause shared lockouts.

**How to apply:** Verify the actual deployment ingress with an authoritative
source before changing proxy trust, and disclose the shared-network availability
trade-off when production ingress remains unverified.

**Persistent PIN throttling:** Treat the shared PIN as a weak guest-access gate,
not individual authentication. Rate-limit in shared PostgreSQL state; never
key protection solely by the caller-controlled installation ID. Keep the
protection secret stable across instances and do not trust forwarded client
addresses until proxy ranges are verified.

**Why:** The user approved persistent throttling across restarts and instances
after the prior lockout was bypassable by rotating installation IDs.

**How to apply:** Preserve global and server-derived network budgets, hash
network identifiers at rest, fail closed when the limiter cannot read its
shared state, and explain shared lockout/DoS limits of the four-digit PIN.
