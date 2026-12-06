---
name: Post-merge Drizzle safety
description: Handle Drizzle schema pushes safely in non-interactive post-merge setup.
---

Inspect the full post-merge logs when `drizzle-kit push` runs without a TTY: it can report a populated-table data-loss warning, then fail on its interactive confirmation even when the setup callback reports success. Never add `--force` to bypass that prompt without a reviewed schema migration.

**Why:** The app's Drizzle schema was only a scaffold, while application tables were created and maintained through API-server SQL. A push proposed deleting populated tables, and the non-interactive runner did not reliably surface the CLI failure as a setup error.

**How to apply:** Before enabling an automatic Drizzle push, confirm the schema represents all app-owned tables and inspect warnings. Keep post-merge setup non-destructive until that source of truth is reviewed.

`tablesFilter` is not a complete protection for legacy objects: Drizzle can still propose dropping sequences belonging to excluded tables, and a failed push may already have applied earlier additive statements. It can also exit successfully after printing an error.

**Why:** A table-filtered additive comparison attempted to drop an excluded Event Arena sequence after creating the requested tables.

**How to apply:** Do not retry with force or cascade. Inspect actual development tables, constraints, and indexes after a partial failure. Review generated DDL before applying dev-only changes, and use the supported Publish flow for managed production schema changes.
