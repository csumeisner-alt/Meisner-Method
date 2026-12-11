---
name: Lightning Round order authority
description: Server-authoritative execution rules for trades during an active Lightning Round.
---

Execute every active Lightning Round fill on the API server and persist the account, positions, lots, order, and event-tagged transaction together. The client must not report a local-only fill as complete for the shared event account. Use event and participant ownership checks, verify the quote and risk, and make retries idempotent by order ID. If the opening order is rejected, allow a participant with no successful event fill to retry with a fresh market buy during the active round; successful retry changes the participant to entered. Lightning positions may use up to 100% of the account, while other Event Arena types keep their own rules. Request a provider quote first; only if that fails, allow a successful server-fetched quote from the last five minutes, report its observation time and age limit, and never trust a client-supplied review price. Reject if neither server source has a usable quote.

**Why:** The leaderboard and final results use server-owned, event-tagged trades; client-only fills previously appeared successful without entering that history, transient provider failures also blocked trades despite a recent server-fetched quote, and a rejected opening order otherwise locked the participant out for the rest of the event.

**How to apply:** Route immediate and pending Lightning fills through the same server transaction before updating local state; let rejected participants make one valid opening market buy if they have no event-tagged fills; use a 100% Lightning position limit; keep quote fallback server-owned, recent, and disclosed.
