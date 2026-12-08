---
name: Event Arena score freshness
description: Server-revalued Event Arena scores stay fresh from quote time even while participants are offline, and transfers keep equity/cash in sync without advancing submission timestamps.
---

For regular Event Arena entries with a valuation snapshot, server-revalued scores use the quote observation timestamp so offline participants remain live on the leaderboard instead of flipping to stale after 5 minutes. Lightning Round leaderboards must also include entered opted-in participants with server-calculated fills even before a leaderboard entry row is written.

Cash transfers must update both `cash_balance` and `equity`/`return_percent` (for all participants, not just cash-only rows) without changing `updated_at`, because `updated_at` enforces the leaderboard submission rate limit. Score submissions that reconcile unapplied transfers must apply the net transfer delta to both `cash_balance` and `equity`.

**Why:** the user explicitly requested that all participants' scores remain live even when they do not log in, and capping freshness at the last snapshot upload or limiting transfer equity updates to legacy cash-only rows broke both live standings and cash transfer totals.

**How to apply:** when changing regular/Lightning leaderboard valuation, cash transfers, or Paper cache writes, keep server-revalued freshness tied to quote time, keep transfer equity updates universal without touching `updated_at`, and preserve `eventArenaAppliedTransferIds` in `@stocksense/paper_v2`.
