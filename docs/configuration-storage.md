# Office configuration storage

The ordered office registry is stored in `configuration.sqlite3` inside the global `.agent-office` data directory. SQLite is owned by the Office backend; agent containers do not mount or open this database. The application requires Node.js22 or later and uses the locked `better-sqlite3` driver, including its platform binaries in the Debian distribution.

## Scope of schema1

Only the former `floors.json` registry has moved. The `offices` table retains IDs, names, order, workspaces, repository names, Forgejo repository identities, palettes and creation metadata. Bindings stay in this record until their own migration, so this first step does not split one registry across SQLite and JSON. Per-office `floorplan.json`, workers, sessions, credentials, documents, task queues and other state retain their current stores.

`schema_migrations` records the immutable migration name/checksum. `PRAGMA user_version=1` identifies this configuration format. A per-row revision detects stale registry writers; positions explicitly preserve floor order. Connections use WAL, a five-second lock timeout, foreign keys enabled and FULL synchronization. Connections are short-lived and no remote API or agent task runs inside a database transaction.

## Upgrade and fresh installation

On startup the backend validates and imports a legacy registry in a single transaction. It preserves an exact private copy of the JSON and a pre-migration SQLite snapshot under:

```text
.agent-office/configuration-backups/offices-v0-<source-hash>/
```

After commit, the live `floors.json` is retired. Its private copy is recovery material, not a second active configuration. Repeating startup does not import it again, including after all offices were deleted. A crash between commit and retirement is recovered by verifying the original against that exact copy.

A clean installation creates the ledger and an empty office table. It does not create an office, agent, account or demonstration configuration. Invalid or duplicate source records, an unknown schema or a changed migration checksum stop the operation with the source retained instead of starting with an empty building.

## Recovery and updates

The managed updater checks the native driver before activation and stops the Office backend before configuration preparation. It leaves agent containers, their homes, credentials and workspaces intact.

Before starting a release that only understands JSON, the updater invokes `distribution/configuration-state.py` from the capable release. It backs up the current configuration, exports the latest office rows to JSON and transactionally returns this database to schema0. Changes made since the upgrade are included; an old JSON backup is not substituted for newer data. A subsequent upgrade can import that current registry again.

Only the known schema1-to-0 conversion is supported. A future or unexpected database schema blocks downgrade instead of discarding information. Do not bypass the updater by launching a JSON-only release against migrated data. In a source deployment, stop the backend and use the same helper as the application user before switching back to older code.

Recovery copies are private and retained deliberately. They are never included in distribution packages. Temporary tests, staging worktrees and transfer bundles are not part of the application's data or recovery material.
