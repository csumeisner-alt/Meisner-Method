# AFTERBURNER 1 — Stage 4 verification

## Scope and schedule

The existing standalone alert worker still waits 30 seconds after startup and
uses `CHECK_INTERVAL_MS = 5 * 60 * 1000`. This is a five-minute sleep **after**
each full worker cycle, not an exact wall-clock cron schedule. No scheduling
interval was changed.

It still retrieves VOO history through `fetchAfterburnerHistory`, whose provider
validates completed daily Yahoo history and freshness metadata before passing
it to the existing V5 engine. Live quote endpoints do not feed notifications.

The V5 calculation module, historical seed, SMA period, allocation, two-close
confirmation, equality behavior, and reconstruction convention were not changed.
The persistence wrapper now records notification recipients in the same
transaction as a confirmed live signal and strategy-state update.

## Signal eligibility and identity

- Only confirmed transitions returned by the existing engine are considered.
- Each notification references the persisted signal ID.
- Both the application and the enqueue SQL reject reconstructed audit signals.
- Historical initialization and manual initialization enqueue nothing.
- Recipient identity is the app's existing anonymous installation ID. This is
  per installation, not a promise of cross-device person-level deduplication.
- Notification settings use the existing dashboard PIN check and client ID.
- Signal and data-health categories default to off and are independently saved.

## Persistent delivery behavior

Three additive tables are defined in the Drizzle schema:

- `afterburner_notification_preferences`: independent opt-in categories.
- `afterburner_notification_health`: one active incident per failure type.
- `afterburner_notification_outbox`: recipient, signal/incident ID, source,
  status, attempts, lease owner, request boundary, attempted token, Expo ticket,
  receipt checks, retry timing, and error details.

Unique signal/installation and incident/installation indexes prevent duplicate
outbox rows. Atomic claims use `FOR UPDATE SKIP LOCKED` and unique ownership
tokens. Delivery rechecks preferences and device enablement before dispatch.

Known transient rejections (including rate limits and invalid provider
credentials) retry with bounded exponential backoff. Accepted tickets are not
resent; receipts are checked in later worker cycles. An Expo receipt marked
successful means acceptance by the downstream push service, not proof that a
person saw it on their phone.

Missing tokens leave notifications queued. Expired tokens disable only the
attempted token and leave the item pending for later registration, rather than
retrying the dead token. A newer token is not disabled by a delayed failure for
an old token. Disabling a category suppresses its unsent backlog. Revoking OS
permission disables device delivery when the app next observes that change.

### Important limit: ambiguous provider submissions

Expo's send endpoint does not provide a server-enforced idempotency key for
exactly-once delivery. A worker crash or network timeout after the dispatch
boundary can leave acceptance unknown. Retrying could deliver twice.

To favor the explicit at-most-one requirement, these records are retained as
`uncertain` and are **not automatically resent**. A claim abandoned before the
dispatch boundary is safe to retry. Stable collapse IDs are also included, but
they are not treated as a guarantee of exactly-once delivery.

Therefore the system does not promise both zero duplicate pushes and guaranteed
delivery under every network failure. Uncertain records remain in the database
for review; there is not yet a user-facing uncertain-delivery inbox or a safe
provider reconciliation mechanism for requests that returned no ticket.

## Health alerts

Stale history, unavailable daily market data, and strategy-evaluation failures
open separate persistent incidents. Repeated cycles for the same active
condition do not fan out more alerts. A successful healthy evaluation resolves
incidents; a later recurrence gets a new incident ID. Unsent alerts for resolved
incidents are suppressed. Recovery itself does not send a notification.

The worker continues to report evaluation exceptions while it is running. Its
existing `/healthz` endpoint is now polled by a separate monitor process in the
same Reserved VM service. The service supervisor runs the worker as a child, so
the monitor remains alive if that child exits. It checks once per minute, opens
the persistent `worker_unavailable` incident after two consecutive failures,
and resolves it only after two consecutive healthy responses. The monitor also
drains the notification outbox while the worker is unavailable, respecting the
existing health-alert preference. Recovery closes the incident but does not
send a separate recovery push.

The worker's five-minute V5 cadence and strategy rules are unchanged. Its health
endpoint uses internal port 8098 by default; set
`AFTERBURNER_WORKER_HEALTH_URL` if the service network requires another URL.

## Verification results

- Full workspace TypeScript check passed.
- Full API suite passed: **350 Node tests**, plus **144 Python tests**.
- The API build passed.
- Focused mobile dashboard and existing price-alert checks passed: **13 tests**.
- The full mobile run passed **854 of 855 tests**. Its failure was the heat-map
  drawer's scheduled-request retry timing assertion (five requests versus four),
  not an AFTERBURNER test. No heat-map code was changed.
- The PostgreSQL integration test used empty session-local temporary tables,
  not real subscriber rows. It exercised duplicate inserts, competing claims,
  claim ownership, retry after explicit rejection, receipt rejection/retry,
  successful receipt processing, missing-token recovery, abandoned claims before
  and after dispatch, and incident resolution/recurrence.
- Unit/store checks exercised BUY and SELL, disabled settings, expired tokens,
  stale/unavailable/evaluation incidents, single-close exclusion, silent
  bootstrap, reconstructed-audit exclusion, and restart-safe accepted tickets.
- API, worker, and Expo development workflows restarted successfully. The worker
  completed a healthy daily-data evaluation with zero new signals.
- The 390 × 844 preview capture confirmed the PIN gate remains present.
  Native Android permission dialogs and actual phone delivery were not verified;
  browser tests cannot prove FCM/Expo delivery on a physical device.

## Before any production release

No production schema changes, deployment, publishing, or real notification
test sends were performed.

The three tables and their constraints/indexes were added to the **development**
database without a broad or forced Drizzle push. Existing tables and historical
signals were not overwritten. A later merged liveness-monitor change added
startup-time check-constraint DDL; the Stage 5 review removed that DDL so schema
changes remain explicit and reviewable.

Review the additive schema diff, verify the actual production database target,
and confirm notification credentials/permissions on an authorized native test
installation before releasing. The database classifier returned `not-connected`
for `DATABASE_URL`; that is not evidence that an external production database
will be migrated by publishing. Do not assume the production migration path
until its connection is confirmed.

## Key implementation files

- `artifacts/api-server/src/lib/afterburnerNotificationStore.ts`
- `artifacts/api-server/src/lib/afterburnerNotificationStore.test.ts`
- `artifacts/api-server/src/lib/afterburnerNotifications.integration.test.ts`
- `artifacts/api-server/src/lib/afterburnerStrategyStore.ts` and its tests
- `artifacts/api-server/src/lib/afterburnerSignalLedger.ts`
- `artifacts/api-server/src/lib/expoPushRequest.ts`
- `artifacts/api-server/src/alert-worker.ts`
- `artifacts/api-server/src/routes/operationFastAndFuriousRoutes.ts` and its tests
- `artifacts/api-server/src/routes/notificationAlertRoutes.ts`
- `artifacts/mobile/app/operation-fast-and-furious.tsx`
- `artifacts/mobile/hooks/usePushNotifications.ts`
- `artifacts/mobile/scripts/operation-fast-and-furious-screen.test.mjs`
- `lib/db/src/schema/afterburnerNotifications.ts` and schema exports
- `lib/api-spec/openapi.yaml` and generated React/Zod contracts

Stage 4 stops here. No subsequent-stage work is authorized by this report.
