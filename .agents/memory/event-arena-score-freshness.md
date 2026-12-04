---
name: Event Arena score freshness
description: Keep server-revalued holdings distinct from fresh server-authoritative cash.
---

For regular Event Arena entries, a server quote can refresh position values but cannot refresh participant-reported position quantities. A score with positions must retain the older of quote time and the submitted valuation-snapshot time. If that snapshot time is missing, use the participant score update time. Cash-only entries can be refreshed from the server's current cash balance.

Cash transfers must not change the participant submission timestamp: that timestamp also enforces the leaderboard submission rate limit. Cash-only leaderboard reads already recompute account value and return from the server balance.

**Why:** a transfer can change cash without updating holdings, and advancing the shared score timestamp caused concurrent score submissions to be rate-limited.

**How to apply:** when changing regular leaderboard valuation, transfer SQL, or participant detail freshness labels, keep cash freshness separate from submitted holdings freshness.
