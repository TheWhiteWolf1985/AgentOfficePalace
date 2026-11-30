# Office configuration storage

The ordered office registry is stored in `configuration.sqlite3` inside the global `.agent-office` data directory. SQLite is owned by the Office backend; agent containers do not mount or open this database. The application requires Node.js22 or later and uses the locked `better-sqlite3` driver, including its platform binaries in the Debian distribution.

## Scope of schema2

The former `floors.json` registry and per-office `floorplan.json` layouts have moved. The `offices` table retains IDs, names, order, workspaces, repository names, Forgejo repository identities, palettes and creation metadata. Bindings stay in this record until their own migration. Schema2 adds the wing level and a separate plan revision to each office, plus `office_desks`: one row per known seat, with its built flag and optional sign text, color, author and time. Coordinates and geometry still come from the shared layout. Labels on future wing desks remain available when that wing is built again. Workers, sessions, credentials, documents, task queues and other state retain their current stores.

`schema_migrations` records immutable migration names/checksums. `PRAGMA user_version=2` identifies this configuration format. Separate registry and layout revisions detect stale writers without making an office rename conflict with an unrelated label change. Positions explicitly preserve floor order. Connections use WAL, a five-second lock timeout, foreign keys enabled and FULL synchronization. Connections are short-lived and no remote API or agent task runs inside a database transaction.

## Upgrade and fresh installation

On startup the backend validates and imports a legacy registry in a single transaction. It preserves an exact private copy of the JSON and a pre-migration SQLite snapshot under:

```text
.agent-office/configuration-backups/offices-v0-<source-hash>/
```

After commit, the live `floors.json` is retired. Its private copy is recovery material, not a second active configuration. Repeating startup does not import it again, including after all offices were deleted. A crash between commit and retirement is recovered by verifying the original against that exact copy.

Schema2 separately imports the layouts of the registered offices in one transaction, verifies their labels/wing, and retires their live `floorplan.json` files against exact private copies under `configuration-backups/office-desks/<office-id>/<source-hash>/`. A pre-migration SQLite snapshot is retained too. A malformed source aborts migration; an unexpected JSON after cutover is retained and reported instead of silently replacing the database.

A clean installation creates the ledger and the empty `offices`/`office_desks` tables. It does not create an office, agent, account or demonstration configuration. Invalid or duplicate source records, an unknown schema or a changed migration checksum stop the operation with the source retained instead of starting with an empty building.

## Recovery and updates

The managed updater checks the native driver before activation and stops the Office backend before configuration preparation. It leaves agent containers, their homes, credentials and workspaces intact.

Before starting a release that only understands JSON, the updater invokes `distribution/configuration-state.py` from the capable release. It backs up the current configuration, exports the latest office rows to JSON and transactionally returns this database to schema0. Changes made since the upgrade are included; an old JSON backup is not substituted for newer data. A subsequent upgrade can import that current registry again.

Known schema2-to-1 and schema1-to-0 conversions are supported, including the combined2-to-0 path. The newer active release supplies the downgrade helper even when the target has an older helper. Schema2 exports current layouts into their workspaces before dropping its own table/columns. An unavailable workspace, unexpected JSON or unknown schema blocks conversion rather than discarding data. A detached office exports its latest layout into the retained checkout, so registering it again preserves its configuration; private recovery copies are retained as well. Do not bypass the updater by launching an older release against migrated data. In a source deployment, stop the backend and use the same helper as the application user before switching back to older code.

Recovery copies are private and retained deliberately. They are never included in distribution packages. Temporary tests, staging worktrees and transfer bundles are not part of the application's data or recovery material.
