# AFTERBURNER PIN unlock baseline

**Status:** Baseline reviewed and approved; a targeted quote optimization has been applied and remeasured.

## Method

- Ran 25 sequential successful unlock requests in each of two controlled network scenarios.
- Normal-shaped network added 25 ms in each direction (50 ms round trip); slow-shaped added 150 ms in each direction (300 ms round trip).
- Used the real PIN authorizer against a temporary, isolated PostgreSQL schema, with successful test-only credentials. The schema was removed after the run; no production tables or rate-limit records were changed.
- Used Yahoo's public VOO/SPXL quote endpoint. Strategy state, validated history, signal history, and notification preferences were fixtures to avoid reading protected or user-owned data.
- Percentiles use nearest-rank P50/P95; maximum is the slowest of 25 observations. Values are milliseconds.
- `Network/API residual` is client request duration minus measured server duration. It includes the deliberately added network delay and local harness overhead; it is not a pure provider latency.

## Timings

Each cell is **P50 / P95 / maximum**.

| Stage | Normal-shaped | Slow-shaped |
| --- | ---: | ---: |
| Client PIN-format validation (harness) | 0.00 / 0.01 / 0.06 | 0.00 / 0.00 / 0.01 |
| Client request, including shaped network and response JSON | 78.89 / 93.62 / 97.93 | 330.41 / 405.66 / 415.88 |
| Network/API residual | 52.25 / 54.97 / 66.27 | 302.16 / 302.78 / 303.99 |
| Server route total | 26.85 / 36.27 / 40.09 | 27.63 / 103.33 / 114.63 |
| PIN authorization (network resolution + authorizer) | 3.04 / 8.51 / 12.21 | 2.87 / 3.42 / 3.78 |
| PostgreSQL rate-limit authorization total | 2.96 / 7.70 / 12.15 | 2.80 / 3.36 / 3.71 |
| PostgreSQL connection acquisition | 0.06 / 0.20 / 0.21 | 0.05 / 0.10 / 0.10 |
| PostgreSQL transaction begin | 0.52 / 0.84 / 1.40 | 0.56 / 0.74 / 1.06 |
| PostgreSQL advisory lock | 0.35 / 0.53 / 1.21 | 0.36 / 0.93 / 1.07 |
| PostgreSQL rate-bucket clock/read | 0.99 / 1.53 / 3.56 | 0.83 / 1.14 / 1.25 |
| PostgreSQL commit | 0.29 / 0.69 / 4.63 | 0.24 / 0.39 / 0.56 |
| Dashboard VOO/SPXL quote fetch (parallel) | 20.72 / 32.72 / 35.31 | 24.36 / 99.61 / 111.90 |
| Validated-history fixture | 0.26 / 0.69 / 1.70 | 0.24 / 0.54 / 0.64 |
| Strategy-state fixture | 0.01 / 0.06 / 0.08 | 0.01 / 0.03 / 0.03 |
| Signal-history fixture | 0.01 / 0.05 / 0.08 | 0.01 / 0.03 / 0.03 |
| Notification-preferences fixture | 0.01 / 0.05 / 0.07 | 0.01 / 0.03 / 0.03 |
| Server response write through finish | 0.38 / 0.86 / 2.89 | 0.34 / 0.52 / 0.59 |

Rate-bucket writes and expired-bucket cleanup are intentionally not measured in the successful-unlock path: the authorizer only performs those after an incorrect PIN. Existing tests still exercise that path and its lockout.

## Findings

1. **Network delay dominates end-to-end time in the shaped scenarios.** The residual rose from about 52 ms at 50 ms added round-trip delay to about 302 ms at 300 ms added delay. The client request medians rose by about 252 ms.
2. **Market quotes are the largest measured server dependency.** Quote fetch was about 21–24 ms at the median and reached 112 ms. The slow-shaped run's high server tail tracks a quote-fetch tail, not a rise in authorization or database time.
3. **PIN authorization and rate-limit database work are comparatively small.** PostgreSQL authorization was about 3 ms at the median and below 8 ms at P95 in both scenarios. Connection acquisition was at or below 0.2 ms; no measured evidence currently points to connection-pool waiting as the main unlock delay.
4. **Response writing is small.** It stayed below 3 ms at the maximum in this run. The dashboard dependency wait, particularly quotes, accounts for most of the server route time.

## Approved change and before/after

After review, dashboard quotes gained a process-local five-second cache. The response keeps the original retrieval timestamp, so cached data is not presented as newly fetched. Missing or failed quotes are not cached; authorization still happens before quote loading. This changes quote freshness by at most five seconds on a cache hit and requires no database/schema changes.

The benchmark was rerun with the same 25 samples, network shaping, real isolated PostgreSQL authorization, Yahoo quote source, and fixture dashboard dependencies. Each cell is **P50 / P95 / maximum**:

| Stage | Normal before | Normal after | Slow before | Slow after |
| --- | ---: | ---: | ---: | ---: |
| Client PIN-format validation (harness) | 0.00 / 0.01 / 0.06 | 0.00 / 0.06 / 0.48 | 0.00 / 0.00 / 0.01 | 0.00 / 0.03 / 0.04 |
| Client request, including shaped network and JSON | 78.89 / 93.62 / 97.93 | 57.48 / 98.45 / 101.10 | 330.41 / 405.66 / 415.88 | 306.50 / 312.82 / 445.32 |
| Network/API residual | 52.25 / 54.97 / 66.27 | 52.99 / 67.27 / 73.52 | 302.16 / 302.78 / 303.99 | 302.74 / 305.85 / 305.91 |
| Server route total | 26.85 / 36.27 / 40.09 | 4.19 / 24.93 / 33.83 | 27.63 / 103.33 / 114.63 | 4.03 / 6.91 / 140.39 |
| PIN authorization | 3.04 / 8.51 / 12.21 | 3.34 / 12.00 / 22.10 | 2.87 / 3.42 / 3.78 | 3.26 / 5.75 / 9.12 |
| PostgreSQL authorization total | 2.96 / 7.70 / 12.15 | 3.19 / 11.35 / 21.41 | 2.80 / 3.36 / 3.71 | 3.15 / 5.65 / 9.04 |
| PostgreSQL connection acquisition | 0.06 / 0.20 / 0.21 | 0.09 / 0.35 / 12.92 | 0.05 / 0.10 / 0.10 | 0.05 / 0.12 / 0.15 |
| PostgreSQL transaction begin | 0.52 / 0.84 / 1.40 | 0.56 / 2.25 / 2.83 | 0.56 / 0.74 / 1.06 | 0.58 / 0.71 / 0.71 |
| PostgreSQL advisory lock | 0.35 / 0.53 / 1.21 | 0.39 / 0.93 / 1.19 | 0.36 / 0.93 / 1.07 | 0.40 / 0.54 / 0.55 |
| PostgreSQL rate-bucket clock/read | 0.99 / 1.53 / 3.56 | 1.02 / 2.08 / 3.30 | 0.83 / 1.14 / 1.25 | 0.92 / 1.95 / 3.08 |
| PostgreSQL commit | 0.29 / 0.69 / 4.63 | 0.31 / 0.75 / 1.00 | 0.24 / 0.39 / 0.56 | 0.30 / 0.71 / 6.01 |
| Dashboard VOO/SPXL quote fetch | 20.72 / 32.72 / 35.31 | 0.36 / 0.77 / 18.30 | 24.36 / 99.61 / 111.90 | 0.36 / 0.74 / 130.87 |
| Validated-history fixture | 0.26 / 0.69 / 1.70 | 0.29 / 0.63 / 0.74 | 0.24 / 0.54 / 0.64 | 0.31 / 0.66 / 0.68 |
| Strategy-state fixture | 0.01 / 0.06 / 0.08 | 0.02 / 0.07 / 0.08 | 0.01 / 0.03 / 0.03 | 0.01 / 0.07 / 0.11 |
| Signal-history fixture | 0.01 / 0.05 / 0.08 | 0.01 / 0.07 / 0.08 | 0.01 / 0.03 / 0.03 | 0.01 / 0.06 / 0.11 |
| Notification-preferences fixture | 0.01 / 0.05 / 0.07 | 0.01 / 0.07 / 0.08 | 0.01 / 0.03 / 0.03 | 0.01 / 0.06 / 0.11 |
| Server response write through finish | 0.38 / 0.86 / 2.89 | 0.35 / 1.45 / 2.78 | 0.34 / 0.52 / 0.59 | 0.33 / 0.42 / 0.44 |

The cache reduced median server time by about 22.7 ms (normal-shaped) and 23.6 ms (slow-shaped). Median quote-fetch stage fell from about 21–24 ms to 0.36 ms. Slow-shaped P95 server time fell from 103.33 ms to 6.91 ms. Normal-shaped client-request P95 did not improve (93.62 to 98.45 ms), and both maximum client-request times increased slightly in these two small samples. The network residual was essentially unchanged, as expected.

The cache does not eliminate cold quote latency: maximum quote-fetch time was 18.30 ms normal-shaped and 130.87 ms slow-shaped after the change. Authorization and PostgreSQL timings did not materially improve; their higher after-run tail outliers indicate run-to-run database scheduling noise, not a cache effect. No database tuning is indicated by these results.

## Measurement limits

- Client validation was measured in the controlled Node harness, not on a phone.
- The harness measured response-body receipt and parsing, but not a mounted React Native screen's committed visible frame. The app now logs `dashboard_visible` after its authorized dashboard render; that real-device P50/P95/max still needs an instrumented phone session.
- History, strategy, signal, and preferences were fixtures, so their table values validate orchestration overhead only, not live production source latency.
- The shaped network is reproducible test latency, not a claim about any user's carrier or Wi-Fi.

## Security and regression checks

- A UUID request ID now links the mobile timing events to the server's route timing log. PINs, device installation IDs, credentials, and request bodies are excluded from timing records.
- PIN validation, rate-limit thresholds and persistence, fail-closed authorization, cache controls, and dashboard authorization ordering were not optimized or weakened.
- Route checks confirm invalid PINs remain unauthorized, throttling remains enforced, and rejected requests do not call dashboard quote/history/state/ledger/preference readers.
- After the cache change, 872 mobile tests, 388 API tests, and 149 Python tests passed; library, mobile, and API TypeScript checks passed.
