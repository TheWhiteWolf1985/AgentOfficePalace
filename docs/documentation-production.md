# Documentation workflow candidate

Approved plan: https://chatgpt.com/space/page_15504f4518048191b3fe7df0639516fd

## Mandate and baseline

Development and isolated qualification only. VM108 and VM107 are excluded from all connections and writes. All Office VMs in the development LAN are test systems; VM112 may host synthetic fixtures. No company documents, policies or credentials enter this checkout or its fixtures. No stable release, main merge or production rollout is implied.

Baseline: main RC27/2721aa2; bounded policy fix RC28/878c052; native plugin 0.1.0/f755502. Existing graphics WIP and prior deliveries are protected. Work branch: codex/documentation-production.

## Required contract

- One request/issue, revision and attempt; browser and requester MCP use the same service.
- Explicit versioned documentation profile. Legacy single-file tracker publication remains compatible and opt-in.
- Create/update Markdown files and indices only, within approved prefixes. No rename, delete, symlink, protected-source edit or hidden bulk migration. Bounded file/count/aggregate limits; preserve bytes and history.
- One change set binds base commit, proposed SHA, operations, before/after hashes and policy revision. Writing, analysis and editing attest the same SHA; edits invalidate reviews.
- The authorized editor opens the PR. A distinct configured chief identity approves it at the exact SHA; the protected merge remains a separate controlled operation. No administrative bypass.
- A verified merge atomically enqueues publication. One configured target, one publisher, fixed authenticated protocol, no agent shell or credentials. Verify target identity, remote, clean checkout, expected SHA and exclusive writer custody; fast-forward and verify resulting SHA/files before a durable receipt.
- Reconcile pending/uncertain effects after retry/restart. Never repeat a merge or overwrite a divergent checkout. Keep the issue open until the chief verifies delivery and completes it.
- No rewind of Git, issue history or the operational ledger. An incompatible old application refuses newer state; corrective content uses another approved PR/publication.

## Implementation sequence

1. Change-set and policy contracts; validation and regression fixtures.
2. Protected provider operations with distinct identities and immutable review SHA.
3. Target receiver, durable receipts, exclusive writes and backend outbox/recovery.
4. Shared executor/browser/MCP integration and distribution/upgrade compatibility.
5. Linux/Forgejo/SSH/Docker fixture matrix and real-agent chain on VM112; native requester and browser evidence.
6. Candidate package, manifest/digests, dry-run, cleanup and GO/NO-GO report. Corporate adoption remains with the coordinator.

## Qualification status

IN PROGRESS. No new capability is qualified or enabled by this document. Production-specific OFFICE_RULES mapping, writer custody and target integration require the coordinator's independent verification on the actual environment; tests here use a neutral equivalent contract only.

## Development checkpoint, 9 December

Implemented behind a closed qualification gate: bounded create/update manifests; private UTF-8 chunk uploads; one backend Git object store; requester browser UI on the existing command service; distinct editor/chief provider operations; SHA-bound writing/analysis/editing quorums; automatic publication outbox; fixed SSH receiver with fast-forward, physical hashes and durable receipts. The legacy profile remains separately supported.

The operational ledger now has schema 2 to prevent older applications from misunderstanding new states. Opening a schema 1 ledger for writing first creates a private consistent SQLite backup, then advances only the metadata version in one transaction. Read-only inspection supports schema 1. Downgrade to an application supporting only schema 1 is blocked; do not restore an old ledger over subsequent tracker effects.

Local checkpoint checks: server/client typecheck pass; 81 targeted tests, 76 pass and 5 explicitly skipped live-provider cases; real local-Git create/update/recovery test passes; Chromium requester panel test passes. These are not live Forgejo, SSH, Docker or real-agent qualification. Those gates remain pending; `DOCUMENTATION_BUILD_QUALIFIED=false` prevents enabling the new runtime.

VM112 identity was rechecked through the authenticated Proxmox control plane: UUID c8ef6d26-1abd-4ac6-8723-82266fb8f7e8, address 192.168.1.52, baseline RC27/0.1.357. Consistent configuration/Forgejo database backups and private configuration archive were created only on that test VM under `/var/backups/aop-doc-qa-20261209`. Isolated namespace `/var/lib/agent-office-palace/doc-qa-20261209` belongs to this task. Ordinary Office/Forgejo/Nginx remain running. No VM108/VM107 connections or changes.

## Target adoption contract

One dedicated, non-root publisher UID owns a clean checkout and a private state directory outside it. No unrelated process uses that UID or writes that checkout. SSH accepts a dedicated key with a forced receiver command, no PTY, agent/X11/TCP forwarding or user rc. Root/administrative writers cannot be technically prevented; their changes cause dirty/divergent/hash checks to block, and must be coordinated at adoption. A flock is only the cooperating writer lock, not proof against an administrator.

The backend has a private publisher JSON configuration (`id`, `host`, `port`, `user`, `keyFile`, `knownHostsFile`, `remote`, `branch`). Host keys come from authenticated provisioning, never accept-new or disabled verification. The target receiver uses a private configuration (`version:1`, `id`, `instance`, `office`, `repositoryId`, `checkout`, `state`, `remote`, `branch`, `allowed`, `protected`, `maxFiles`, `maxFileBytes`, `maxTotalBytes`, optional `tokenFile`, `login`, `caFile`). Its repository credential is read-only. Policies and target limits must match exactly. No target, user, key, credential or grant is generated/activated on an ordinary installation by an update.

Limits: maximum 32 files, 1 MiB per file, 4 MiB per change set; configurable lower bounds. Upload chunks 24 KiB; the private upload store is bounded at 64 MiB/512 blobs. Source content is read by authorized paths and chunks at a pinned SHA. No delete, rename, symlink or executable changes; source/protected rules are not writable. Operational recovery retains the existing finite inventory bound of 100 requests per pilot binding; this limit must remain visible and be addressed before a longer-lived adoption exceeds it.

Crash ownership is not guessed: an abrupt process loss leaves the provider lease fenced. An authorized operator must establish that the old holder cannot write before transferring ownership. Graceful restart can recover pending idempotent target publications; a lost non-idempotent provider response without verifiable correlation stays blocked. Never reset a provider lease or rewind the database merely to make startup pass.
