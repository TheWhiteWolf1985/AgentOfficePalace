# Office configuration storage

The ordered office registry is stored in `configuration.sqlite3` inside the global `.agent-office` data directory. SQLite is owned by the Office backend; agent containers do not mount or open this database. The application requires Node.js22 or later and uses the locked `better-sqlite3` driver, including its platform binaries in the Debian distribution.

## Scope of schema4

The former `floors.json` registry and per-office `floorplan.json` layouts have moved. The `offices` table retains IDs, names, order, workspaces, repository names, Forgejo repository identities, palettes and creation metadata. Bindings stay in this record until their own migration. Schema2 adds the wing level and a separate plan revision to each office, plus `office_desks`: one row per known seat, with its built flag and optional sign text, color, author and time. Coordinates and geometry still come from the shared layout. Labels on future wing desks remain available when that wing is built again.

Schema3 adds `agents`: stable ID, office, seat, display name, normalized unique name, kind (agent or shared shell), desired office role/type, owner, creation metadata, order and revision. Fixed 3D NPCs are not workers and are unaffected. Composite foreign keys enforce an office's own seat; unique constraints reserve names across the building, one occupant per seat and one chief per office. Seat nulls and temporary keys are used only inside a transaction when swapping assignments; the application rejects incomplete identities. A separate office-level agent revision protects additions/removals from stale writers. Runtime updates do not advance these configuration revisions.

Schema4 adds `agent_settings`, keyed one-to-one by agent ID: optional provider, requested model/effort, instructions, color and avatar appearance, plus a revision. Null values preserve inherited defaults. Runtime, active container engine, session identifiers and account bindings remain in `workers.json`, which keeps the agent ID as a reference. Registered floors hydrate identity and settings from SQLite; legacy copies of migrated fields in the initial JSON are ignored and removed by the next ordinary save. Invalid settings abort migration rather than disappearing silently. The low-level standalone provider manager retains its JSON adapter for compatibility. Secrets and effective Forgejo grants stay in their private stores: the SQL assignment describes desired configuration and cannot grant remote permissions. Old workers without a saved assignment default to operator/temporary, without provisioning or revoking accounts.

`schema_migrations` records immutable migration names/checksums. `PRAGMA user_version=4` identifies this configuration format. Separate registry, layout and agent revisions detect stale writers without making unrelated configuration changes conflict. Positions explicitly preserve floor and agent order. Connections use WAL, a five-second lock timeout, foreign keys enabled and FULL synchronization. Connections are short-lived and no remote API or agent task runs inside a database transaction.

## Upgrade and fresh installation

On startup the backend validates and imports a legacy registry in a single transaction. It preserves an exact private copy of the JSON and a pre-migration SQLite snapshot under:

```text
.agent-office/configuration-backups/offices-v0-<source-hash>/
```

After commit, the live `floors.json` is retired. Its private copy is recovery material, not a second active configuration. Repeating startup does not import it again, including after all offices were deleted. A crash between commit and retirement is recovered by verifying the original against that exact copy.

Schema2 separately imports the layouts of the registered offices in one transaction, verifies their labels/wing, and retires their live `floorplan.json` files against exact private copies under `configuration-backups/office-desks/<office-id>/<source-hash>/`. A pre-migration SQLite snapshot is retained too. A malformed source aborts migration; an unexpected JSON after cutover is retained and reported instead of silently replacing the database.

A clean installation creates the ledger and the empty `offices`/`office_desks`/`agents`/`agent_settings` tables. It does not create an office, agent, account or demonstration configuration. Invalid sources, duplicate IDs, an unknown schema or a changed migration checksum stop the operation with the source retained instead of starting with an empty building. Existing duplicate display names follow the previous deterministic suffix rule while retaining IDs and original unique names.

Schema4 retains a coherent schema3 backup under `configuration-backups/agent-settings-v3-<hash>/`. Settings are validated using the existing provider and avatar contracts, imported transactionally and joined by stable ID. A settings-only change uses the same office agent revision and journal as an identity change; unrelated runtime saves do not advance settings revisions.

Schema3 backs up the legacy worker snapshots privately under `configuration-backups/agents/<office-id>/<hash>/`. When a configuration change spans SQL identity and the remaining JSON, a private `workers.pending.json` journal records the previous snapshot, its expected new hash and the SQL revision. Files are replaced atomically and flushed before commit. Recovery takes the database write lock, restores the old file before an interrupted commit or retains the new state after commit, then removes the journal. Unexpected external changes stop recovery without overwriting the file. The journal is temporary recovery material, not another active configuration or a distributable asset.

## Recovery and updates

The managed updater checks the native driver before activation and stops the Office backend before configuration preparation. It leaves agent containers, their homes, credentials and workspaces intact.

Before starting a release that only understands JSON, the updater invokes `distribution/configuration-state.py` from the capable release. It backs up the current configuration, exports the latest office rows to JSON and transactionally returns this database to schema0. Changes made since the upgrade are included; an old JSON backup is not substituted for newer data. A subsequent upgrade can import that current registry again.

Known schema4-to-3, schema3-to-2, schema2-to-1 and schema1-to-0 conversions are supported, including combined paths. The newer active release supplies the downgrade helper even when the target has an older helper. Schema4 first exports the latest settings joined with runtime and identity before removing only agent_settings. Schema3 recovers pending writes and exports current identities joined with the current settings/session snapshots before removing its own table/column. Schema2 similarly exports current layouts. An unavailable workspace, inconsistent snapshot, unexpected JSON or unknown schema blocks conversion rather than discarding data. A detached office exports its latest layout and agent definitions into the retained checkout, so registering it again preserves its configuration; private recovery copies are retained as well. Late session writes from a closing/moved manager cannot reinsert SQL identities or alter a new workspace. Do not bypass the updater by launching an older release against migrated data. In a source deployment, stop the backend and use the same helper as the application user before switching back to older code.

Recovery copies are private and retained deliberately. They are never included in distribution packages. Temporary tests, staging worktrees and transfer bundles are not part of the application's data or recovery material.
