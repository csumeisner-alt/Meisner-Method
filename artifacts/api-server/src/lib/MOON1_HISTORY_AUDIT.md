# MOON 1 history audit

Run the independent, read-only comparison with a complete, explicit OHLC JSON
snapshot and the API server's `DATABASE_URL`:

```sh
pnpm --filter @workspace/api-server run audit:moon1 -- /path/to/moon1-ohlc.json
```

The snapshot is the exact history to verify, from the first replay session
through `latestCompletedSession`. It must contain matching VOO and SPXL bars
for every session, in chronological order:

```json
{
  "latestCompletedSession": "2026-12-04",
  "expectedSessions": ["2026-12-03", "2026-12-04"],
  "vooCandles": [
    {
      "sessionDate": "2026-12-03",
      "timestamp": 1796256000,
      "open": 600,
      "high": 605,
      "low": 599,
      "close": 604,
      "nextSessionOpenAt": "2026-12-04T14:30:00.000Z"
    },
    {
      "sessionDate": "2026-12-04",
      "timestamp": 1796342400,
      "open": 604,
      "high": 607,
      "low": 603,
      "close": 606,
      "nextSessionOpenAt": "2026-12-07T14:30:00.000Z"
    }
  ],
  "spxlCandles": [
    {
      "sessionDate": "2026-12-03",
      "timestamp": 1796256000,
      "open": 100,
      "high": 101,
      "low": 99,
      "close": 100,
      "nextSessionOpenAt": "2026-12-04T14:30:00.000Z"
    },
    {
      "sessionDate": "2026-12-04",
      "timestamp": 1796342400,
      "open": 100,
      "high": 102,
      "low": 100,
      "close": 101,
      "nextSessionOpenAt": "2026-12-07T14:30:00.000Z"
    }
  ]
}
```
Each bar's `nextSessionOpenAt` must be the next regular 9:30 a.m. New York open.
The final bar points to the next regular open after the snapshot ends.

The audit replays the frozen MOON 1 rules in its own implementation. It compares
all signal fields, fills, pending signal, held position, processed dates, and
model values with saved MOON 1 rows. It exits with status 1 and lists the fields
that differ. PostgreSQL is opened using a read-only transaction; the command
contains no data-writing queries and does not read or modify AFTERBURNER data.
