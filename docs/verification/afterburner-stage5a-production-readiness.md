# AFTERBURNER 1 — Stage 5A remediation report

## Result

**Remediation implemented and verified in development. Production approval
remains blocked by the configuration and migration steps below.**

No V5 calculation, allocation, initialization convention, historical signal,
five-minute evaluation interval, trading behavior, or notification-delivery
policy was changed. No deployment, publication, production data write, or real
push send was initiated for this work.

## 1. PIN security

The old process-local installation-ID lockout has been replaced with a shared
PostgreSQL authorizer:

- Five incorrect attempts from one network lock that network for 15 minutes.
- A separate global budget of 100 incorrect attempts locks the shared PIN gate
  for 15 minutes, bounding guesses from rotating networks as well.
- Counters and lockouts live in the new `afterburner_pin_rate_limits` table.
  All API instances must use the same database and stable `SESSION_SECRET`.
- Every authorization decision is serialized with a transaction-scoped
  PostgreSQL advisory lock; comparison, counter updates, and commit happen
  together. Twenty concurrent requests across two independent pools produced
  exactly five rejected guesses and fifteen throttled requests.
- PostgreSQL's clock defines windows and expiration, avoiding server-clock skew.
- A correct PIN does not clear previous incorrect-attempt counters.
- A database outage, missing table, invalid network configuration, or missing
  protection secret fails closed with HTTP 503. Lockouts return HTTP 429 with
  `Retry-After`. Incorrect PINs still return 401.
- Network keys are HMAC-SHA256 digests. The table stores no raw IP address, PIN,
  candidate PIN, or PIN-derived digest. PIN comparison remains timing-safe.
- Installation IDs still scope existing notification preferences, but do not
  determine the authentication throttle.

### Network trust

The default identity is the TCP peer address, with IPv4-mapped normalization and
IPv6 /64 grouping to resist rotating privacy addresses. `X-Forwarded-For` is
ignored unless the immediate peer matches an explicitly configured
`AFTERBURNER_TRUSTED_PROXY_CIDRS` range. Trusted chains are walked right-to-left
until the first untrusted address.

The production environment currently has no configured trusted-proxy ranges.
Replit's documentation did not establish a trustworthy forwarding-header
contract or proxy CIDR list. None was guessed or configured.

This conservative default prevents header spoofing, but users behind one
reverse-proxy address may share a network lockout until the ingress mapping is
verified. Do not configure `0.0.0.0/0`, `::/0`, an unverified hop count, or
arbitrary leftmost-header trust. If stable trusted proxy ranges cannot be
established, keep conservative grouping and explicitly accept the availability
trade-off or use a stronger authenticated gate in a separately approved change.

### Limits of a shared four-digit PIN

Only 10,000 possible values exist. Rate limiting slows online guessing but
cannot make a shared PIN equivalent to individual authentication. Anyone who
knows the PIN can share it. Attackers can deliberately exhaust the network or
global failure budget and temporarily deny legitimate access. NAT users share
a network budget; distributed attackers can consume the global budget.

Changing `SESSION_SECRET` changes the network-key namespace, so it must remain
stable across instances. The global budget does not depend on that key. A
database administrator can change the counters. Volumetric denial of service
still requires platform/edge controls.

## 2. Worker recovery

The independent monitor now owns a restart supervisor:

- Child exits and spawn failures schedule a replacement after exponential
  backoff: 5, 10, 20, 40, 80, 160, then a maximum of 300 seconds.
- A worker with confirmed unhealthy progress is terminated after a 12-minute
  supervisor startup grace. It gets SIGTERM first and SIGKILL after 10 seconds
  if needed.
- A replacement is never spawned until the old child emits `close`.
- Worker process groups are terminated/cleaned up so quote subprocesses do not
  survive normal supervised recovery.
- Shutdown cancels queued replacements and does not restart the child.
- Two successful health observations of a worker with a completed cycle are
  required before closing an incident and resetting restart backoff.
- A responsive worker still in its existing bounded startup grace is neither
  a false outage nor a verified recovery.
- Restart requests occur before incident persistence. Database failure can
  prevent an incident write but does not prevent local recovery.

The existing five-minute V5 evaluation sleep is unchanged. Existing
transactional strategy-state locks, ledger uniqueness, outbox uniqueness,
claim tokens, and durable dispatch markers remain the duplicate-prevention
mechanisms. No claim/receipt behavior was relaxed: ambiguous sends are still
not blindly resent.

### Verification boundary

A real isolated Node child was crashed, replaced, and shut down successfully.
The test child has no database, market-data, or push code. Unit tests also cover
backoff, hung-worker escalation, no overlapping replacements, recovery reset,
shutdown cancellation, and database-independent restart requests.

The existing real notification-worker workflow was deliberately not restarted
or interrupted in this stage: starting it can drain real queued notifications.
The new production supervisor bundle was built, but activating it against real
subscriptions and performing an operational outage drill require explicit
authorization.

The monitor is a separate process and does not rely on the worker to detect or
report an outage. Both remain in the same configured Reserved VM service.
Host/service-wide failure still needs platform or external monitoring; this
change is not a multi-host monitoring service. A hard kill of the monitor
itself is not covered by the child-crash integration test.

## 3. Signal history integrity

Read-only inspection found these **already existing** development triggers:

- `afterburner_signal_history_immutable`: BEFORE UPDATE OR DELETE, per row.
- `afterburner_signal_history_no_truncate`: BEFORE TRUNCATE, per statement.

Both call `reject_afterburner_signal_history_mutation()`, which raises
`AFTERBURNER signal history is append-only`.

These objects were not created or changed during Stage 5A. This updates the
earlier Stage 5 assessment, which had established only application-level
immutability.

The new read-only integration test compares every relevant field of all 89
persisted reconstructed rows with the Stage 2 CSV seed: direction, positions,
first qualifying date/price/SMA, confirmation date/price/SMA, and execution
session/time. All match.

Before and after verification:

| Measurement | Before | After |
| --- | --- | --- |
| Total signal rows | 89 | 89 |
| Reconstructed audit rows | 89 | 89 |
| Complete ledger checksum | `64794c84d1c448f1ad496d30cd30ed7d` | Same |

### Protection assessment

The triggers reject ordinary UPDATE, DELETE, and TRUNCATE operations, including
accidental application DML. They do not stop a database owner or privileged
administrator from disabling/dropping the triggers or table.

Defense in depth would use a non-owner runtime role with SELECT/INSERT on the
ledger and the required sequence privileges, but without UPDATE, DELETE,
TRUNCATE, schema-creation, or ownership privileges. REVOKE alone is not a
boundary when the app uses the table-owning role. Ownership of Replit-managed
production objects must stay with `neondb_owner`.

**Publish does not carry functions, triggers, custom roles, or grants.** They
must be separately reviewed and applied by an authorized database administrator
after explicit approval. No new trigger, role, grant, ownership change, or
production protection was applied here.

## 4. Production database findings

Connection discovery found only `DATABASE_URL` in the runtime code. Credential
classification returned `not-connected` for workspace secret matching, while
the environment service reports `DATABASE_URL` as runtime-managed and present.
`EXTERNAL_DATABASE_URL` is absent and unused by the runtime.

The supported production read-only database returned `neondb` as database and
`neondb_owner` as connected role. Its public schema contains the app's existing
paper-trading, Event Arena, notification-device, watchlist, and other tables,
but **none of the five existing AFTERBURNER tables**. The new PIN table is
therefore also still required.

This establishes the managed production replica's schema, not proof that no
Publish-only connection override exists. Confirm the deployed API and worker
both use this database before applying changes. `REPLIT_DATABASE_MIGRATIONS`
is not configured, and no app-owned migration pipeline is documented.

### Six required tables

1. `afterburner_strategy_state`
2. `afterburner_signal_history`
3. `afterburner_notification_preferences`
4. `afterburner_notification_health`
5. `afterburner_notification_outbox`
6. `afterburner_pin_rate_limits`

Their indexes, checks, signal-ID sequence, and outbox foreign key must accompany
them. The health/outbox checks must include `worker_unavailable`.

### Safe migration plan for review — not executed

1. Confirm the deployed API and Reserved VM worker's database mapping and any
   Publish-only override. Confirm production recovery/PITR arrangements with
   the database owner.
2. Inspect the complete development-to-production schema diff in Replit's
   supported Publish review. Do not publish yet and do not select “overwrite
   data.”
3. The acceptable AFTERBURNER diff is additive: the six missing tables and their
   indexes, constraints, sequence, and foreign key. Reject unrelated table or
   column drops, renames, truncation, data replacement, ownership changes, or
   changes to existing app records. Review all existing app tables, not only
   those represented by the partial Drizzle schema.
4. Separately review the existing append-only trigger/function definitions and
   any least-privilege runtime-role plan. Obtain approval for the manual
   administrator step because Publish does not copy these objects.
5. Verify that API and worker share a stable `SESSION_SECRET`; verify trusted
   ingress ranges before setting `AFTERBURNER_TRUSTED_PROXY_CIDRS`.
6. After a later explicit deployment approval, use only the confirmed database
   owner's supported schema process. For this managed database, that is the
   reviewed Publish flow, not a shell push or application startup DDL.
7. Schema synchronization does not copy the 89 data rows. The existing ledger
   bootstrap reads the validated bundled audit seed and inserts with conflict
   protection; a later authorized application startup/read must be checked for
   exactly 89 reconstructed records with unchanged audit fields. They must not
   enqueue notifications. Existing strategy initialization remains unchanged.
8. Verify all six tables, constraint definitions, trigger presence, role
   privileges, audit row counts/values, dashboard access, persistent lockouts,
   and worker recovery before enabling real notification delivery.

### Commands

Safe verification commands used:

```sh
pnpm --filter @workspace/api-server run test
pnpm --filter @workspace/mobile run test
pnpm run typecheck
pnpm --filter @workspace/api-server run build
```

There is **no approved production terminal migration command** in this
repository. `pnpm --filter @workspace/db run push` reconciles against whichever
`DATABASE_URL` is present and may propose dropping app-owned tables missing from
the partial Drizzle schema. The post-merge script intentionally skips it.
Neither it nor `push-force` was run.

Only the new PIN rate-limit table and its expiry index were created in
development, using additive explicit DDL. No production schema/data was
modified. No migration/deployment hook or startup DDL was added.

## 5. Exact final test results

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Complete API/server Node suite | 366 | 0 | 0 |
| Complete Python suite | 144 | 0 | 0 |
| Complete mobile suite | 856 | 0 | 0 |
| **Total tests** | **1,366** | **0** | **0** |

Workspace typecheck and API/worker/monitor builds passed. The development API
was restarted, returned `{"status":"ok"}` through the proxied health endpoint,
and its startup log was clean.

The passing tests include:

- Installation-ID rotation and spoofed forwarding-header rejection.
- Trusted-proxy chain resolution and IPv6 /64 grouping.
- Concurrent requests from two PostgreSQL pools.
- Restart persistence, lockout expiry, global failure budget, correct-PIN
  handling, and missing-table fail-closed behavior.
- Actual isolated child crash/replacement, hung child termination escalation,
  capped restart backoff, no overlapping children, and shutdown cancellation.
- Startup grace, two-check recovery, incident deduplication, and recovery
  independent of failed database writes.
- Existing notification retry/receipt/claim/deduplication tests.
- All 89 persisted historical audit records and existing V5 replay/reference
  tests.

No new mobile code was changed. A new mobile build was not needed for the
server-side remediation; the existing mobile test and typecheck coverage was
rerun. Physical Android remote push delivery remains unverified.

## 6. Files changed

New:

- `artifacts/api-server/src/lib/afterburnerPinSecurity.ts`
- `artifacts/api-server/src/lib/afterburnerPinSecurity.test.ts`
- `artifacts/api-server/src/lib/afterburnerWorkerSupervisor.ts`
- `artifacts/api-server/src/lib/afterburnerWorkerSupervisor.test.ts`
- `artifacts/api-server/src/lib/afterburnerSignalIntegrity.integration.test.ts`
- `lib/db/src/schema/afterburnerPinSecurity.ts`
- This report.

Updated:

- `artifacts/api-server/src/routes/operationFastAndFuriousRoutes.ts`
- `artifacts/api-server/src/routes/operationFastAndFuriousRoutes.test.ts`
- `artifacts/api-server/src/afterburner-monitor.ts`
- `artifacts/api-server/src/lib/afterburnerWorkerMonitor.ts`
- `artifacts/api-server/src/lib/afterburnerWorkerMonitor.test.ts`
- `lib/db/src/schema/index.ts`

## 7. Outstanding approval/manual steps

- Confirm production connection mapping and review the additive schema diff.
- Approve and arrange production append-only trigger/permission protections.
- Verify proxy trust configuration without trusting caller-controlled headers.
- Authorize activating the new supervisor against real notification
  subscriptions and a controlled operational recovery drill.
- Complete physical Android notification/permission/token/receipt testing.
- Accept the inherent availability/security limitations of a shared four-digit
  PIN or approve a stronger identity mechanism separately.

**Stop point:** Stage 5A remediation is complete. No deployment or notification
activation has been performed. Await explicit approval.
