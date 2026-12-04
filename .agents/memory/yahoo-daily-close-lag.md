---
name: Yahoo daily close publication lag
description: Yahoo can list a completed session's daily candle without a Close for hours after the bell; how AFTERBURNER handles it.
---
Yahoo (both yfinance max history and the v8 chart `range=10d`) can return the newest completed XNYS session with Open/High/Low/Volume but `Close` = NaN/null for hours after the official close (observed Dec 3, 2026, still missing ~4 h after the bell). It can also appear and then disappear between requests.

Rule: only the newest completed session may be excluded for this reason, and only until the next session opens. History is then validated through the prior session, flagged `awaitingOfficialCloseSession`, and the dashboard reports STALE, never FRESH. Older gaps or NaN closes still fail closed. Never substitute an intraday/quote price for the missing close.

A saved strategy state that is ahead of a lagging history must be kept as-is (no regression, no "history gap" unavailable status).

**Why:** treating the missing close as invalid history took the whole AFTERBURNER dashboard to DATA UNAVAILABLE every evening, and the worker also flagged the strategy as needing a manual baseline.

**How to apply:** transient provider/validation failures must never set `manual_initialization_required`; that status is reserved for validated history that truly cannot establish a regime.
