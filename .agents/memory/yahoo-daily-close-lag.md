---
name: Yahoo daily close publication lag
description: Historical Yahoo daily-bar outage; the user subsequently chose app-recorded 3pm Central closes instead.
---
Yahoo (both yfinance max history and the v8 chart `range=10d`) can return the newest completed XNYS session with Open/High/Low/Volume but `Close` = NaN/null for hours after the official close (observed Dec 3, 2026, still missing ~4 h after the bell). It can also appear and then disappear between requests.

The user subsequently replaced waiting for Yahoo's daily close with an app-defined 3pm Central live-quote cutoff. See [Operation Fast and Furious](operation-fast-and-furious.md) for the authoritative rule. The original Yahoo validator remains useful for historical checks, but its publication-lag policy does not govern captured live-price closes.

A saved strategy state that is ahead of a lagging history must be kept as-is (no regression, no "history gap" unavailable status).

**Why:** treating the missing close as invalid history took the whole AFTERBURNER dashboard to DATA UNAVAILABLE every evening, and the worker also flagged the strategy as needing a manual baseline.

**How to apply:** transient provider/validation failures must never set `manual_initialization_required`; that status is reserved for validated history that truly cannot establish a regime.
