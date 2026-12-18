---
name: Paper account value coverage
description: Sampling and coverage rules for paper-trading account equity charts.
---

Use hourly account-equity snapshots for regular paper-account chart ranges. Capture a value only when every held position has a valid live quote; do not substitute average cost. A dated range is available only when snapshots for that account reach the requested start and include a recent endpoint. Keep reconstructed transaction history available in ALL.

For Event Arena charts, use the same account- and event-window-filtered saved samples on both Event Arena and Paper Trading. Seed the series with the exact event opening balance, sample event accounts every 15 minutes, and never add an independently computed live endpoint or lifetime trade history. Leave long gaps unconnected and omit area fill so the chart does not imply unobserved equity movement.

**Why:** Trade-derived points cannot represent unchanged accounts between trades, fallback prices imply values that were never observed, and independently calculated event endpoints made the two screens disagree. Hourly sampling keeps regular-account storage bounded; the event cadence preserves useful week-level movement while both screens share one series.

**How to apply:** Preserve account isolation and reset boundaries. Do not infer shorter-range coverage from account age or from trade points alone. Keep Event Arena and Paper Trading on the shared serialized snapshot store and the same event-window selector.
