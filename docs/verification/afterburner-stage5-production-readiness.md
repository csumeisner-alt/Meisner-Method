# AFTERBURNER 1 — Stage 5 final verification

**Recommendation: NOT READY for deployment review.**

Automated verification is green, but production schema ownership/target could
not be established, the PIN lockout is bypassable by changing the caller-supplied
installation ID, and real Android push delivery has not been tested.

No deployment, publication, production query, production data write, or real
push send was performed.

## 1. Full test and build results

| Area | Result |
| --- | --- |
| API/server Node tests | 355 passed, 0 failed |
| API/server Python strategy tests | 144 passed, 0 failed |
| Mobile tests | 856 passed, 0 failed |
| Combined automated tests | 1,355 passed, 0 failed |
| Workspace typecheck | Passed |
| API server build | Passed |
| Workspace build, including mobile static bundle | Passed with artifact env |
| PostgreSQL integration | Passed; isolated session-local temporary tables |
| Android tab/device check | Not run; `ANDROID_SERIAL` was not configured |

The workspace build requires `PORT` and `BASE_PATH` for the Canvas artifact.
Unconfigured invocations failed on those missing environment values; the full
build passed with `PORT=8081 BASE_PATH=/__mockup pnpm run build`. The build
rewrites generated mobile output, so the pre-existing tracked static output was
restored afterward.

The earlier Stage 4 heat-map retry-timing failure did not recur in this full
mobile run. No Stage 5 test failure remains.

## 2. V5 strategy integrity

- `artifacts/api-server/src/lib/afterburnerV5.ts` is unchanged by the Stage 3,
  Stage 4, and follow-up commits reviewed here.
- The implementation still calculates SMA100 as the trailing 100 completed
  daily VOO closes.
- The existing engine tests cover two consecutive strict closes, equality
  resetting confirmation, stale/missing/duplicate/intraday data rejection,
  binary SPXL/VOO transitions, and no repeated transition while already in the
  target position.
- The chronological TypeScript replay still matches the independent Python
  Decimal reference and the 89-record Stage 2 audit seed.
- The first confirmed regime remains a silent baseline under the documented
  reconstruction convention; reconstructed rows are excluded from live signal
  notification enqueueing.
- App code has no brokerage-order placement path from V5 and the strategy tests
  verify that initialization does not create signals.
- The signal ledger uses append-only inserts and conflict-ignore behavior; no
  application UPDATE/DELETE path was found. Immutability is enforced by
  application code, not a database trigger or permission boundary.

## 3. Notification lifecycle and reliability

Verified by unit, route, and PostgreSQL temporary-table tests:

- BUY and SELL live transitions are enqueued by signal ID in the strategy
  transaction. Preliminary closes, initialization, and reconstructed audit
  rows do not enqueue signal notifications.
- Unique signal/installation and incident/installation keys, atomic
  `SKIP LOCKED` claims, and claim tokens prevent duplicate work across retries
  and worker restarts.
- Definitive transient provider/ticket/receipt failures are retained and retried
  with backoff. Accepted tickets are followed up with Expo receipts.
- Invalid tokens are disabled only if the token still matches the attempted
  token; the queued notification can resume after a fresh token is registered.
- Missing tokens are not sent. Preference changes are rechecked before
  dispatch; health and signal preferences are independent and default off.
- Revoked OS permission disables that installation’s remote device registration
  when the app next observes the permission change.
- Ambiguous post-dispatch results remain `uncertain` and are not resent. This
  protects at-most-once dispatch but means an uncertain push might not reach a
  phone. Expo acceptance is not proof of display or human receipt.
- The new PIN-protected status view shows only failed/uncertain records scoped
  to the supplied installation ID. It does not return Expo push tokens.

## 4. Workers and recovery

- V5 scheduling remains `CHECK_INTERVAL_MS = 5 * 60 * 1000`. The worker sleeps
  five minutes after each sequential cycle; actual start-to-start time also
  includes cycle duration. No cadence change was made.
- The worker’s `/healthz` and independent monitor’s `/healthz` both returned
  healthy after restart. The worker subsequently reported a real completed
  cycle. The monitor polls every 60 seconds, opens an outage after two
  consecutive unhealthy checks, and requires two healthy checks to resolve it.
- Unit tests exercise outage deduplication, recovery, and a new incident after
  recovery. The PostgreSQL test verifies `worker_unavailable` can be persisted
  under the current schema.
- Outbox and ledger idempotency tests cover repeated processing and claims
  across repository instances.
- No deliberate worker kill was performed. The liveness transition was tested
  with simulated health responses, not by interrupting a live worker process.
- The monitor logs worker-child exit and raises a deduplicated incident, but it
  does not respawn the child. Operator/workflow restart is required to restore
  a child that has exited. A separate monitor-of-the-monitor is not present;
  the Replit service health endpoint is configured, but production restart
  behavior was not tested.

## 5. Database changes and migration safety

### Schema reviewed

Stage 3/4 introduced the strategy state and signal ledger tables, plus:

- `afterburner_notification_preferences`
- `afterburner_notification_health`
- `afterburner_notification_outbox`

The notification schema also adds indexes and check constraints, including
source/category restrictions, allowed event/status values, and a foreign key
from a live notification to its signal ledger row. The later worker-monitor
change widened allowed health/event values to include `worker_unavailable`.
These are additive table/index changes and constraint expansions; no
table/column drop, truncate, or historical-ledger rewrite was found.

During this Stage 5 audit, the monitor’s startup-time `ALTER TABLE DROP
CONSTRAINT` / `ADD CONSTRAINT` logic was removed. The database skill forbids
startup-time DDL. The existing development schema already contains the
expanded worker-monitor constraints. The application now expects schema changes
to be applied through the approved database path rather than self-migrating.

### What was inspected and what remains unknown

Read-only development schema inspection found all five AFTERBURNER tables and
the widened check constraints. The PostgreSQL integration test used temporary
tables created only for that connection and did not modify existing rows.

`listProjectDatabases` classified `DATABASE_URL` as `not-connected`, and
`REPLIT_DATABASE_MIGRATIONS` is unset. The app has no committed migration
directory. Production ownership, actual production schema, and whether the
database is Replit-managed or external therefore remain unverified. No
production database query or migration was attempted.

### Exact schema commands and effects

- `pnpm --filter @workspace/db run push` runs
  `drizzle-kit push --config ./drizzle.config.ts` against the `DATABASE_URL`
  present in that shell. It reconciles the Drizzle schema to that database and
  can propose changes outside AFTERBURNER. **Do not run it against an
  unverified target.** The project’s post-merge script deliberately skips
  Drizzle push because application-owned SQL tables are not all represented in
  Drizzle; it warns that a push could propose dropping them.
- `pnpm --filter @workspace/db run push-force` is more dangerous and was not
  run. It bypasses prompts and must not be used for this production review.
- There is no safe production terminal migration command in this repository.
  If the database is confirmed Replit-managed, Replit Publish is the supported
  schema-diff and migration review flow: inspect the generated SQL and warnings
  in Publish, then the project owner explicitly approves. That publish flow
  was not opened or run. If production uses an external database, its owner’s
  documented migration process must be confirmed instead.

**Production schema readiness cannot currently be established.** Confirm the
actual database target and inspect its schema diff before any deployment
approval.

## 6. Security and access

Verified:

- Dashboard, notification preference, and delivery-status routes require the
  PIN. Incorrect PINs return 401; five failures for one installation ID lock
  that ID out for 15 minutes. PIN comparison is timing-safe and protected
  responses use `Cache-Control: no-store`.
- Tests reject missing/malformed client IDs and unauthorized preference/status
  requests.
- The PIN is read server-side from environment configuration; this audit did
  not read its secret value. It is not included in client bundle code or API
  response bodies.
- Push tokens are selected internally for delivery, excluded from the status
  response, and not included in notification payloads. No source path was found
  that intentionally logs a token.

Deployment concern:

- PIN lockout is process-local and keyed by `x-operation-client-id`, which is
  supplied by the caller. A caller can rotate IDs, and another server instance
  does not share the lockout map. The tested lockout works for a repeated ID but
  is not a robust brute-force boundary for a shared four-digit PIN.

## 7. Physical Android tests still required

Use an authorized standalone Android build and test:

1. Allow notifications, enable signal and health preferences separately, and
   confirm they remain independent after app restart.
2. Deny permission, confirm the app does not register/send to that device, then
   grant it in Android Settings and confirm token registration recovers.
3. Deliver a confirmed BUY and SELL to opted-in devices and verify visible
   notification contents, channel behavior, and tap handling.
4. Verify disabled preferences receive nothing and another installation’s
   preferences/status remain isolated.
5. Confirm FCM v1 / EAS credentials are valid, an invalid token is disabled
   safely, and an Expo receipt reaches the expected state.
6. Simulate or safely stage a worker outage and recovery with a test
   installation; verify one outage alert and no duplicate after restart.

No physical Android device was available in this run (`ANDROID_SERIAL` was not
set). Native permission UI and remote push display are not verified.

## Final disposition

**NOT READY FOR DEPLOYMENT REVIEW** until the production database target/schema
and migration diff are confirmed, the weak PIN lockout boundary is addressed or
accepted, and native Android notification delivery is validated. No production
data or deployment state was changed in Stage 5.
