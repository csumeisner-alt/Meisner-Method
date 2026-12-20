# Read-only MOON 1 historical-performance audit

MOON 1 is retired. The replay is archived here for offline verification only.
This tooling creates a snapshot report. It never calls a strategy cycle,
changes frozen thresholds, edits ledgers, sends notifications, or migrates
the application database.

## Evidence capture

Run from the repository root. The existing API-server dependencies and
Python market-data dependencies must already be installed.

1. Obtain OHLC JSON once with the existing provider:
   `python3 artifacts/api-server/src/lib/fetch_afterburner_backtest.py > /tmp/moon1-audit-ohlc.json`
2. Capture the workspace strategy rows using a single repeatable-read,
   read-only transaction:
   `node scripts/audits/capture-moon1-performance.mjs`
3. Capture the pure production replay/chart output without importing storage
   or worker modules:
   `node --experimental-strip-types scripts/audits/capture-moon1-production.mjs`
4. Run the independent Decimal/share-based analysis:
   `PYTHONDONTWRITEBYTECODE=1 python3 scripts/audits/run_moon1_performance.py`
5. Run the independent math tests:
   `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/audits -p 'test_*.py' -v`

The default evidence directory is `generated-artifacts/moon1-audit/`, excluded
from Git and publishing. Capture arguments can override the destination and
input snapshot. No credentials are placed in output files.

`moon1_performance.py` does not import the production replay or the earlier
TypeScript reference oracle. The existing saved-ledger audit remains a useful
additional check:

`pnpm --filter @workspace/api-server run audit:moon1 -- /absolute/path/to/ohlc.json`

## Report generation

The report builder requires validated chart sources. The supplied report
evidence contains the validated data files and `chart-validations.json`.
Revalidating is mandatory if a chart builder or baked chart dataset changes.
The builder verifies SHA-256 hashes before embedding the exact source strings.

`node scripts/audits/build-moon1-report.mjs`

The HTML embeds all report data. It fetches no market data or protected API
when opened; interactive charts require only the pinned, integrity-checked
Atta CDN runtime. Tables and narrative remain readable if the runtime is
unavailable.

## Interpretation boundaries

- All checks apply to the captured workspace database, not an independently
  inspected production database.
- Full MOON 1 history starts at the first shared VOO/SPXL OHLC session. The
  matched comparison begins at the documented saved AFTERBURNER audit start,
  2013-04-18; earlier AFTERBURNER ledger rows are not invented.
- All benchmarks use identical fund OHLC marks, start/end dates, and capital.
  AFTERBURNER retains its actual saved cutoff-price signal convention.
- Recovery BUYs in an already bearish regime, and their subsequent exits, are
  disclosed. The audit does not resolve the frozen priority wording by
  silently adding a bearish-regime veto.
- Price-only results exclude dividends, trading costs, and taxes. Exact
  definitions of Sharpe, drawdown, exposure, rolling windows, and regimes are
  embedded in the report.
- Evidence is research output, not a live execution feed or a guarantee of
  future performance.
