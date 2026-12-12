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

### Preserving pending local edits

An operator may opt in with `preservePending: true` in the receiver's private configuration. The default still requires a clean checkout. This option changes neither the approved office policy/hash nor the receipt format, requester permissions or exclusive writer-custody requirement. Shared writable checkouts must first obtain a separately verified exclusive publication window; a cooperative `flock` alone does not fence SMB, Obsidian or other uncoordinated writers. The receiver continues to reject group-writable or foreign-owned trees. Never remove this check just to enable the option.

In preservation mode, staged and unstaged changes, local deletions/renames, untracked and ignored regular files may remain when the incoming approved change set touches different paths. An overlap, including file/directory ancestry, stops before fast-forward; the receiver does not attempt a textual merge even for separate lines in the same file. Local commits, unfinished Git operations, symlinks, invalid/oversized snapshots and divergent or advanced remote history also block. The publisher never stashes, resets, cleans, stages or commits local edits; Git automatic stashing is explicitly disabled.

Before a fast-forward the receiver durably saves a private snapshot of the pending bytes, semantic staged diff and original index under `state/pending/<job-key-sha256>/`. `snapshot.json` binds those files to the exact job, captured HEAD, file hashes and original index hash. Directories are0700 and files0600; these potentially sensitive bytes never enter the software package, an MCP result or the repository. Limits are10000 pending paths,64MiB of pending bytes,240000UTF-8 bytes of snapshot metadata and256MiB total recovery history. Exceeding a limit stops before publication; backups are never automatically purged to make room.

After the fast-forward, the pending inventory must match and every published file must have its approved hash before a receipt is recorded. Restart before or after a completed fast-forward reuses the same job, snapshot and receipt without remerging. Changed pending bytes or incomplete/corrupt backups after interruption require operator reconciliation and keep the request open. An interruption inside Git may leave its own lock or partial checkout; that is a blocked recovery, not an instruction to delete locks or reset automatically. A later unrelated human edit does not invalidate already verified published files; changing one of those published files prevents current delivery verification.

For recovery, first stop competing writers, preserve the current checkout and private journal, and inspect the saved job/HEAD and snapshot hashes. Compare local current bytes with the saved copies before deciding what to restore. The raw saved index belongs to `capturedHead`; never copy it over a newer index/HEAD blindly. No automatic recovery command overwrites local edits or rewinds Git. Conflict and preservation failures are exposed as fixed actionable codes without host paths or secret contents. Enabling this behavior on a real vault remains a separate adoption operation after source/history and writer coordination are qualified.

Limits: maximum 32 files, 1 MiB per file, 4 MiB per change set; configurable lower bounds. Upload chunks 24 KiB; the private upload store is bounded at 64 MiB/512 blobs. Source content is read by authorized paths and chunks at a pinned SHA. No delete, rename, symlink or executable changes; source/protected rules are not writable. Operational recovery retains the existing finite inventory bound of 100 requests per pilot binding; this limit must remain visible and be addressed before a longer-lived adoption exceeds it.

Crash ownership is not guessed: an abrupt process loss leaves the provider lease fenced. An authorized operator must establish that the old holder cannot write before transferring ownership. Graceful restart can recover pending idempotent target publications; a lost non-idempotent provider response without verifiable correlation stays blocked. Never reset a provider lease or rewind the database merely to make startup pass.

## Forgejo actor authentication

Forgejo 17 rejects `read:user` on repository-scoped PATs, and `/user` rejects those PATs with 403. HTTP Basic with a PAT does not validate its username (a negative test with another username still returned repository 200), so it is not an identity proof. Do not widen a PAT to all repositories or trust its supplied username.

The editor and chief instead authenticate using their individual restricted Forgejo accounts, whose credentials remain in private backend files. Before privileged operations the backend verifies the actual `/user` identity, non-administrator/restricted status and exactly one accessible repository with the configured immutable repository ID. These are the same automatically restricted account constraints already used by Agent Office (`max_repo_creation=0`, no organization creation/hooks/local imports). Runtime configuration `documentActorsFile` maps worker/role/login to a private `passwordFile`; it is never mounted into a worker or the MCP adapter. Branch protections still enforce editor/chief separation and exact-SHA review/merge. Controller Git and target-reader PATs remain repository-scoped. No existing account or credential was modified to resolve this limitation; qualification uses newly generated fixture accounts only.

## Qualification progress after checkpoint 0.1.360

Linux full regression on the corrected isolated fixture: 1,064 tests, 1,058 passed, zero failed, six provider-dependent skips. The two real Forgejo verticals were then run sequentially and passed, including cloned/foreign owner rejection, protected branches, exact-SHA distinct editor/chief accounts, response-loss reconciliation and rejected-PR rework on the same issue. Receiver four-test Linux suite passed, including a real subprocess crash after fast-forward before saving the receipt. Real SSH transport additionally verified Unicode beyond 16 KB, identical receipts on replay, shell/forwarding denial and pinned host-key failure. These remain separate from real-LLM acceptance.

The final deterministic dry run uses the actual requester SDK, operational SQLite, Forgejo and forced-command SSH target. It exercises three files, clarification, all ten deterministic roles, rejected PR/new PR, graceful restart after merge and database save failure after target publication; retry reuses the physical receipt and an older ledger is refused. `tests/support/documentation-dry-run.ts` requires explicit `AOP_DOCUMENTATION_QA` and a fresh `AOP_DOC_RUN` per complete run; preserve the same provider/store instead of restoring old state. Full output and previous history remain private in the QA namespace.

Delivery now supports authenticated, bounded file retrieval with optional `file`/`offset` in `office_delivery`; only paths in the attested manifest are readable at the immutable reviewed SHA. The browser reconstructs and SHA256-checks the download. No provider account is required for the requester. Tests reject other requesters, unknown/private paths, corrupt bytes and revocation during a read. Upload buffers are removed only after durable revision/rejection/completion; append-only ledger proofs retain all prior reviews and change sets.

`node bin/office-request-renew.mjs CONFIG GRANT_ID HTTPS_MCP_ENDPOINT NEW_PRIVATE_ACCESS_FILE` is an explicit local operator action. It preserves the same grant identity/subject/office/actions/assignments so an existing request remains authorized, rotates only the secret and expiry, refuses revoked/browser grants, and writes no credential to stdout. Provisioning never renews automatically or widens scopes. Give the plugin installer the new private access file plus explicit URL/instance, following its existing README; do not copy credentials between instances.

Ownership transfer is an operator procedure, never automatic failover. Stop/drain and isolate the old backend; revoke/remove **all** its controller, chief and editor provider capabilities (including PATs, password/API and Git access), verify denial at the provider, advance the provider fence generation, provision distinct replacement actors and protections, then activate the replacement. Revoking only the controller PAT does not fence separately held actor passwords. Do not copy/restore an operational identity into a running second owner. No request or issue history is deleted during transfer.

Real Codex acceptance, native client/browser integration on the isolated runtime, final distribution image/provenance, install/update/restore and the candidate GO/NO-GO remain in progress. No company target or policy has been qualified here.

Mechanical enablement gate: the final deterministic three-file dry run passed, including authenticated requester delivery download. Full former-principal fencing passed against Forgejo. The official Linux packer produced a clean first-party archive and three checked container images. Rootless adapter acceptance passed clean install, successful update, bad-image rollback and kill/restart recovery while preserving private files. `DOCUMENTATION_BUILD_QUALIFIED` now allows explicitly provisioned test bindings to run the real-agent acceptance; default installations remain off and no production environment is certified by that flag.

## Real-agent capability finding and correction

All ten actual Office Codex containers authenticated and participated in the first run. The chief took the same issue and delegated nine colleagues; real drafts returned. The chain correctly stopped before staging: controlled executors intentionally have no filesystem or shell, while the initial transport helper required creating a local file and invoking Node. No PR, publication or false completion followed. Complete sessions were preserved privately before a graceful pause.

The corrected executor contract offers `write-document` with literal UTF-8 chunks (at most 16,000 bytes), a stable draft key and the returned byte cursor. An atomic private draft journal binds content and cursor, survives restart and rejects conflicting retries. The backend computes SHA256, byte count and base preimage; its returned manifest entry is passed to the existing protected `stage-changes`. Revised text uses a new draft key. File, aggregate, scope, role and buffer quotas still apply; no shell, arbitrary filesystem or Git access is granted. The obsolete Node upload helper has been removed. Programmatic binary upload remains separate.

Targeted correction tests passed (25/25); full qualification and the real chain must be rerun before a final candidate verdict. Resume keeps the original issue, acceptance, delegates and transcripts; no ledger or provider history is reset.

Controlled source reads also return literal Markdown for large files, in UTF-8-aligned chunks of at most 16,000 bytes. Following `next` reconstructs the complete source without shell or base64 decoding; the full-file hash and byte count stay stable. A cursor inside a Unicode character is rejected. This closes the corresponding read-side capability gap for maintenance of existing long pages.

## Concurrent recovery and unchanged rework bytes

The second real-agent run opened and rejected its first PR, then exposed two additional faults. The background reconciler could race an authenticated executor for the same intent and produce stale revision errors. After rejection, an unchanged file referenced by its original manifest had no remaining transfer buffer; this local precondition was incorrectly classified as an uncertain remote outcome. The issue stayed open and no target was changed. All ten sessions and the pending intent were retained before a graceful pause.

Executor commands and the background pump now share a per-request FIFO queue; unrelated requests remain independent. Stage preflight validates all content before reserving an external effect. Rework may reuse exact bytes from this request's immutable prior Git change sets, verified against its current policy, path and SHA256; old approvals never transfer. Missing content gives DOCUMENT_CONTENT_REQUIRED without exposing a host path or creating a false remote intent. The retained old intent can be reconciled after explicitly fencing the old holder; its ledger/history is not rewritten.

## Controlled filesystem boundary

Final review found that reusing a worker could retain a full legacy checkout in its `/workspace` mount, independently of the protected source API. Controlled workers now use a separate empty read-only workspace. Prior workspaces remain on the host and are never copied into that mount; existing compute is recreated if its mount does not satisfy this boundary. A nonempty isolated directory fails closed. Legacy unconfigured offices retain their current writable independent checkouts. Adoption must also use clean controlled sessions and backend-only provider credentials: no filesystem change can erase information already present in an old conversation.

The expanded deterministic regression now preserves existing index links, reads/writes large Unicode chunks and reuses unchanged rework bytes from the immutable Git proof. Its first expanded run completed publication correctly but its old one-chunk download assertion failed for the newly enlarged file; the harness now follows delivery cursors and verifies the reassembled bytes. The failed harness result is retained; a fresh complete run is required.

## Candidate 0.1.370: resume an already published delivery

This fix is based on 0.1.366/c29. It changes no approved policy, policy hash,
operational schema or executor identity. No external requester operation, scope
or tool is added. An already merged request remains on the same issue, revision,
change set and physical publication receipt.

The chief's internal `office_request policy` now explains delivery evidence;
`office_request read` returns `deliveryContract` to the configured chief with the
exact criterion keys, current sequence and a JSON tool-call example. Every own key
of `arguments.evidence` must be a verbatim criterion, with no extra keys, and every
value a nonempty string of at most 2000 characters. Replace example placeholders
with independently verified findings: the placeholders themselves are rejected.
Validation errors carry an actionable hint, including through an older bridge
that only displays the error string. This is a tool contract, not a policy edit.

Identical `deliver` retries preserve the original attestation. Different evidence
cannot overwrite it. A repeated `complete` verifies the existing recorded business
completion and current tracker/target before returning without another closure.
A stale sequence still requires a fresh read. Physical verification must return
exactly the existing persisted receipt, including its digest; the fix never
silently substitutes a newly computed receipt.

### Local operator intent

Run as the owner of the private controlled configuration, using this candidate's
Node and CLI. Drain/stop only the isolated instance when first adding this optional
configuration field; do not invoke the global installer or alter other services.

```bash
"$PKG/bin/node" "$PKG/bin/office-resume-delivery.mjs" \
  --configuration "$PRIVATE/configuration.json" \
  --office '<configured-office-id>' \
  --request '<existing-request-uuid>' \
  --sequence '<current-sequence-from-read>' \
  --key 'delivery-resume-01'
```

The CLI has no database, network or service-control capability. It atomically
queues an intent in the private sibling `delivery-resumes.json` and adds only
`deliveryResumesFile` to runtime configuration on first use. Both files stay0600;
Linux requires ownership by the service UID. A local exclusive lock rejects
concurrent writers. A lock surviving a killed CLI must be inspected by the operator
before removal; it is not automatically discarded. An interrupted write before
configuration activation is safely recoverable by repeating the original command.

File format (the values are local operator choices, never requester arguments):

```json
{
  "version": 1,
  "commands": [
    {
      "office": "synthetic-documents",
      "request": "00000000-0000-4000-8000-000000000001",
      "sequence": 43,
      "key": "delivery-resume-01"
    }
  ]
}
```

The queue is limited to16 commands and32KiB. Runtime loads it before exposing the
request listener and then during its serialized recovery pump. The command must
match the one configured documentation office. It resolves the configured chief
from existing executor identities and rechecks the original request authorization,
policy, provider ownership, current issue and exact persisted physical receipt.
Missing/expired/revoked authorization or inconsistent state blocks recovery; this
feature does not renew credentials or repair facts. A paused/busy chief leaves the
notification prepared until that same chief becomes available.

A successful new intent appends a durable `notify-chief` effect with action
`delivery-resume`; it never resets the old notification or calls merge/publish.
If delivery is absent the notification supplies the evidence contract. If it is
already attested, the message requests only `complete` with a freshly read sequence.
It does not delegate, take, revise, reopen or create any issue/PR.

The stable key is idempotent over the original command. Repeat it with the original
sequence to retry transmission; changing its content conflicts. A later explicit
operator wake-up after a previous notification finished requires a NEW key and
current sequence. Restart revalidates the durable key; it does not blindly repeat
a done/uncertain notification. Prepared notifications resume, while an uncertain
notification still requires explicit operator recovery. A finished chief turn
remains distinct from business completion.

### Isolated update and rollback

Take consistent backups and inventory the isolated application's effects before
updating. Preserve the old package unchanged. Compile the fixed sources in a new
staging directory with Node22 and the pinned dependency lock. Keep Linux native
modules, frontend, Node and the three qualified images from the verified366
package; the fix changes only backend JavaScript, the Office bridge and the new
operator CLI. A Linux replacement/overlay must identify its exact source commit
and list every changed file/hash. Do not copy Windows native modules into it.

Start only the isolated instance with its existing private home/runtime/config
and the new package. Preserve the old policy, grant, executor, tracker, publisher,
identity and SQLite files. Check the request remains publishing/verified/open and
use the operator command above. Verify one new notification, one attestation and
one closure, with zero new merge/publish effects. Preserve transcripts and receipts.

A graceful stop drains executor/recovery work; prepared resume intents survive.
No database migration is needed. Rolling back the executable does NOT roll back
business effects. Before returning to366, drain and inventory all newly queued
intents/effects;366 ignores the optional operator-file configuration and cannot
process a pending `delivery-resume` notification. Keep its file and history for
forward recovery. Never restore an old SQLite snapshot over later issue/target
changes, undo the merge/publication, or copy back an old ChatGPT refresh token.

Already registered operator intents are skipped as no-ops on startup, including
after their original request grant expires; they do not regain a dispatch right.
Any pending notification still checks live request authorization before delivery.
This prevents historical entries in the private intent file from blocking an
otherwise valid restart or generating a second wake-up. Retiring accepted entries
from that bounded operator file does not delete the durable commands/events.

For an existing running366 instance, stop/drain its actual Node process gracefully
and wait for the lease to be released before starting the replacement. Do not kill
a `runuser` wrapper that may force-kill its child after a short timeout. A stale
active owner or uncertain effect is a recovery block, not permission to clear the
lease or modify SQLite. Existing authentication and chief identities are reused.
