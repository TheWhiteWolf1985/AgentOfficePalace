# Documentation workflow candidate

## RC46 — request declarations

The authenticated intake can supply verbatim declarations for a new Markdown note and link-only changes. Office verifies the original command fingerprint and authorized criteria before staging. The visible attribution distinguishes the requester's statement from independent inspection. The validator checks the representation and the changed-file manifest on both snapshots.

Updating the software preserves existing pins and policies. Before using this feature, check the actual pinned verifier, wiki scripts and contract in each office. An existing immutable checker may still reject a declaration. Test compatibility on an isolated copy. Never edit a pinned script in place or weaken the source requirement.

For an accepted draft with no PR, no clarifications and no outstanding effects, a validator-only change requires explicit operator approval. Preserve the old policy in the configured historical policy file, increment the revision and update only the validation digest. The private adoption record uses `mode` equal to `validator-refresh`, `request`, `revision`, current `sequence`, `previous` and `target` policy hashes. Run configuration preflight. The authorized chief follows the latest read guidance for `refresh-base`, delegates again and obtains fresh reviews on the replacement commit. Stop on any mismatch. The same issue and request remain authoritative.

Before upgrading, keep the previous release, pinned files, policy history and a consistent backup. Roll back the application only after checking policy and ledger compatibility. Preserve any subsequent work and reconcile external effects before recovery. Never restore an old ledger over newer requests or published changes.

The following sections record earlier trials.

Approved plan: https://chatgpt.com/space/page_15504f4518048191b3fe7df0639516fd

## Final candidate: 9 December 2026

**GO for the bounded candidate and an independently authorized adoption trial; not an automatic production GO.** The frozen application is **0.1.366**, code commit **`c29f6965b6a1b3c2101746c326bcd3b444a03dcc`**, branch **`codex/documentation-production`**. The report-only commit after that code does not change or rebuild the frozen package. Nothing has been merged to main, tagged, published as an RC or installed in the company environment by this task.

The final acceptance section below supersedes the explicitly historical checkpoints. Production OFFICE_RULES mapping, real target writer custody, capacity and the coordinator's installation/acceptance remain open adoption gates. VM108 and VM107 were never contacted. Ordinary VM112 remains on its pre-test RC27/0.1.357; the candidate ran in the separate synthetic namespace.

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

Candidate qualification is complete within the evidence and limits below. Production-specific OFFICE_RULES mapping, writer custody and target integration require the coordinator's independent verification on the actual environment; tests here use a neutral equivalent contract only. The build qualification constant is not authorization to provision a binding or a proof that a particular company's rules are enforced.

## Historical development checkpoint, 9 December

Implemented behind a closed qualification gate: bounded create/update manifests; private UTF-8 chunk uploads; one backend Git object store; requester browser UI on the existing command service; distinct editor/chief provider operations; SHA-bound writing/analysis/editing quorums; automatic publication outbox; fixed SSH receiver with fast-forward, physical hashes and durable receipts. The legacy profile remains separately supported.

The operational ledger now has schema 2 to prevent older applications from misunderstanding new states. Opening a schema 1 ledger for writing first creates a private consistent SQLite backup, then advances only the metadata version in one transaction. Read-only inspection supports schema 1. Downgrade to an application supporting only schema 1 is blocked; do not restore an old ledger over subsequent tracker effects.

Local checkpoint checks: server/client typecheck pass; 81 targeted tests, 76 pass and 5 explicitly skipped live-provider cases; real local-Git create/update/recovery test passes; Chromium requester panel test passes. These are not live Forgejo, SSH, Docker or real-agent qualification. Those gates remain pending; `DOCUMENTATION_BUILD_QUALIFIED=false` prevents enabling the new runtime.

VM112 identity was rechecked through the authenticated Proxmox control plane: local identity and network address confirmed, baseline RC27/0.1.357. Consistent configuration/Forgejo database backups and private configuration archive were created only on that test VM under `/var/backups/aop-doc-qa-20261209`. Isolated namespace `/var/lib/agent-office-palace/doc-qa-20261209` belongs to this task. Ordinary Office/Forgejo/Nginx remain running. No VM108/VM107 connections or changes.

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

At that checkpoint, real Codex acceptance, native client/browser integration on the isolated runtime, final distribution image/provenance, install/update/restore and the candidate GO/NO-GO remained in progress. Their final results are recorded below. No company target or policy has been qualified here.

Mechanical enablement gate: the final deterministic three-file dry run passed, including authenticated requester delivery download. Full former-principal fencing passed against Forgejo. The official Linux packer produced a clean first-party archive and three checked container images. Rootless adapter acceptance passed clean install, successful update, bad-image rollback and kill/restart recovery while preserving private files. `DOCUMENTATION_BUILD_QUALIFIED` now allows explicitly provisioned test bindings to run the real-agent acceptance; default installations remain off and no production environment is certified by that flag.

## Real-agent capability finding and correction

All ten actual Office Codex containers authenticated and participated in the first run. The chief took the same issue and delegated nine colleagues; real drafts returned. The chain correctly stopped before staging: controlled executors intentionally have no filesystem or shell, while the initial transport helper required creating a local file and invoking Node. No PR, publication or false completion followed. Complete sessions were preserved privately before a graceful pause.

The corrected executor contract offers `write-document` with literal UTF-8 chunks (at most 16,000 bytes), a stable draft key and the returned byte cursor. An atomic private draft journal binds content and cursor, survives restart and rejects conflicting retries. The backend computes SHA256, byte count and base preimage; its returned manifest entry is passed to the existing protected `stage-changes`. Revised text uses a new draft key. File, aggregate, scope, role and buffer quotas still apply; no shell, arbitrary filesystem or Git access is granted. The obsolete Node upload helper has been removed. Programmatic binary upload remains separate.

Targeted correction tests passed (25/25); full qualification and the real chain then required rerunning before a final candidate verdict. Resume kept the original issue, acceptance, delegates and transcripts; no ledger or provider history was reset.

Controlled source reads also return literal Markdown for large files, in UTF-8-aligned chunks of at most 16,000 bytes. Following `next` reconstructs the complete source without shell or base64 decoding; the full-file hash and byte count stay stable. A cursor inside a Unicode character is rejected. This closes the corresponding read-side capability gap for maintenance of existing long pages.

## Concurrent recovery and unchanged rework bytes

The second real-agent run opened and rejected its first PR, then exposed two additional faults. The background reconciler could race an authenticated executor for the same intent and produce stale revision errors. After rejection, an unchanged file referenced by its original manifest had no remaining transfer buffer; this local precondition was incorrectly classified as an uncertain remote outcome. The issue stayed open and no target was changed. All ten sessions and the pending intent were retained before a graceful pause.

Executor commands and the background pump now share a per-request FIFO queue; unrelated requests remain independent. Stage preflight validates all content before reserving an external effect. Rework may reuse exact bytes from this request's immutable prior Git change sets, verified against its current policy, path and SHA256; old approvals never transfer. Missing content gives DOCUMENT_CONTENT_REQUIRED without exposing a host path or creating a false remote intent. The retained old intent can be reconciled after explicitly fencing the old holder; its ledger/history is not rewritten.

## Controlled filesystem boundary

Final review found that reusing a worker could retain a full legacy checkout in its `/workspace` mount, independently of the protected source API. Controlled workers now use a separate empty read-only workspace. Prior workspaces remain on the host and are never copied into that mount; existing compute is recreated if its mount does not satisfy this boundary. A nonempty isolated directory fails closed. Legacy unconfigured offices retain their current writable independent checkouts. Adoption must also use clean controlled sessions and backend-only provider credentials: no filesystem change can erase information already present in an old conversation.

The expanded deterministic regression now preserves existing index links, reads/writes large Unicode chunks and reuses unchanged rework bytes from the immutable Git proof. Its first expanded run completed publication correctly but its old one-chunk download assertion failed for the newly enlarged file; the harness now follows delivery cursors and verifies the reassembled bytes. The failed harness result is retained; the fresh complete 366 run passed as recorded below.

## Final acceptance and version boundaries

The following are observed results, not promises inferred from a green flag. Private raw evidence is retained under the task-owned VM112 directory `/var/lib/agent-office-palace/doc-qa-20261209`; sanitized summaries are in the development checkout's ignored `AI/EXECUTION/DOCUMENTATION_PRODUCTION_20261209`. Neither directory belongs in a software distribution. Credentials, grants, private configuration, transcripts and database/WAL/SHM/backup files were not added to Git or images.

| Check | Version actually exercised | Result and evidence |
| --- | --- | --- |
| Full Linux regression | 366 | 1,070 tests: **1,063 pass, 0 fail, 7 skip**; `qualification-366-general.log` and `final-evidence.json`. |
| Actual Forgejo matrix | 365 | **6 pass, 0 fail**: all former principals fenced; protected editor/chief/rework/lost reply; personal and organization owner CAS; legacy ten-executor flow; configured startup/revocation/unavailable chief/restart. The request/provider implementation is unchanged in 366. |
| Remaining general-suite skip | Not executed | One optional legacy HTTP/password-fixture case, `forgejo-agent-live.test.ts`; its exact additional fixture was not provisioned. The other six skipped cases are the separately executed live matrix above. No skipped test is counted as a pass. |
| Receiver subprocess suite | 366 | **4 pass**, including termination after physical fast-forward and before saving the receipt. Uses actual Git and SQLite. |
| Forced-command SSH transport | Earlier candidate, receiver unchanged | Unicode beyond 16 KB, identical replay receipt, denial of shell/forwarding and incorrect pinned host key. |
| Deterministic complete workflow | 366 | Actual SDK, SQLite, Forgejo and SSH; three files including a 31 KB Unicode page; rejected PR/new PR on the same issue; all ten roles; preserved index links; unchanged bytes reused from the immutable Git proof; all delivered chunks reassembled and SHA-checked. |
| Fault/recovery workflow | 366 | Graceful restart after merge; database save failure after target publication; retry reuses the physical receipt. Both a pre-request ledger and a pre-merge backup of the same request are refused. No merge is reapplied. |
| Ten actual Codex agents | 365 | Completed issue 7, PR 8 rejected/closed, PR 9 editor-created and distinct-chief-approved/merged; automatic physical publication and chief delivery. This is a real LLM run, not the deterministic executor fixture. |
| Controlled filesystem, actual Codex | 366 | Policy tool invoked; real Docker mount is separate, empty and read-only; old source and `.git` invisible; kernel refuses a write; previous host workspace preserved. No business mutations in this smoke check. The full ten-agent chain was not repeated after this isolated filesystem hardening. |
| Native Codex requester | Intake on 362, delivery on 365 | Codex **0.174.0-alpha.17** native `app-server`, actual plugin 1.1 and eight MCP tools. Discovery/policy/submit/replay/status/clarification and final downloads succeed. Zero `turn/start` calls; isolated profile. This is not a manual company Desktop UI acceptance. |
| Browser requester | Intake on 362, delivery on 365 | Actual Office application/3D page, named requester, Settings → Requests; clarification of the same request and final file downloads with hashes; no page errors. |
| Rootless adapter lifecycle | Earlier candidate, exact image unchanged in 366 | Clean install, update, bad-image rollback and kill/restart; private files preserved. Exact image ID `sha256:fce7b8002501ce5ea8f48ab335351ea1a32bae1fa93013178139e16bcfc5e8c2`. |
| Official build and packaging | 366 | Typecheck, application build, official Linux packer and three images/16 layers checked for forbidden data pass. |
| Clean packaged installation | 366 | Health/login 200; configuration SQLite schema 7, all seven tables empty, no office, agent, Codex login or MCP activation by default. Installer/configuration/adapter/Git-scratch regressions pass. Five root-owned tunnel tests pass. |
| Packaged operational migration | 366 | Schema 1 → 2 keeps rows, idempotency keys and effects, takes a private consistent backup; the old schema-1-only application refuses schema 2. |

The final deterministic request is `df7202ea-3759-43fa-9bc3-18ab785609d4`; external immutable issue ID `51` (not a displayed issue number), first PR 14; physical receipt `1bf8a2c6548217aeead17b25e0d0cabf751666ee5a6930a00ecfc6bbb4a49bde`.

An earlier organization CAS assertion under concurrent real-agent load observed zero successful owners rather than one: **no double owner was observed**. Its isolated rerun and subsequent full six-case matrix passed. The original failure and diagnostics remain preserved; its root cause was not established and is not relabeled as an environment pass. The expanded Unicode dry run's first failure was a one-chunk assertion in the test downloader after successful business publication; the corrected complete 366 rerun passed. Earlier stopped real-agent runs are likewise retained as evidence of the defects described above.

## Real chain and complete chief transcript

Synthetic request `c9a64f73-ff16-4b7f-93e8-4e3ab79694ad` stayed on **issue 7** throughout both attempts. PR **8** was rejected and closed. All nine colleagues attested each attempt's exact SHA; no approval carried over. The authorized editor created PR **9**, and the distinct chief approved that exact SHA and performed the protected merge.

- Proposed SHA: `b27b68836954642b2fb35202e8a750e4ee01c91c`.
- Merged and physically published SHA: `f2bfbe1176ce10269f80cdbf9e2157c21a6b7c32`.
- Physical receipt: `b62b3daa6ae5de298e13ba842d31b4a89ac2e85bfa03d900df93678b9c2fd082`.
- Updated `indexes/Home.md`; created `pages/real-chain-a.md` and `pages/real-chain-b.md`. Existing index links remained present.
- Only after publication verification and chief delivery did the issue close.

All **10 complete JSONL transcripts**, totaling **5,795,682 bytes**, are retained in the private QA namespace's `transcripts/`. The chief's chain snapshot is **957,286 bytes**, SHA-256 **`83ba728709f381ea71b29fc919eb3228f0e74d33e31db8d60aa3bfc6b9b8a7e8`**, with 19 assistant messages and a final `task_complete`. Its last answer explicitly reports the issue, both PRs, proposed/merged SHAs and verified receipt. This immutable snapshot precedes the separate workspace smoke. Earlier interrupted transcripts remain in `transcripts-blocked-capability/` and `transcripts-blocked-rework/`; nothing is substituted with a summary claiming a complete transcript.

## Frozen handoff artifacts

Private VM112 delivery directory: `/var/lib/agent-office-palace/doc-qa-20261209/candidate-v0.1.366`. This is a locally produced official-format candidate, not an uploaded release. The manifest's `v0.1.366` tag field is packer metadata; it does not mean a Git tag or GitHub release exists.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `release.json` | Manifest | `082847e13e4fee96e7399ff302aa8f2a56df907d2a615192237607d1b89c107d` |
| `agent-office-linux-amd64.tgz` | 154510192 | `de412baa496fd119c684c1a14a2a95262cbf0b5bf23d0f300af63fe574a2d352` |
| `codex-agent-linux-amd64.tgz` | 380049956 | `f82b33f8c41ffa7ec4503602d7dbdd3a1db0f5bcdacb114db9ec285e5518a018` |
| `agent-office-release.py` | 27312 | `fcee3b0c318dec56a05b087ab311e1f728baf238f82363f8db3d1b0767514238` |
| Generic plugin `agent-office-plugin-0.1.1-generic.zip` | 9366 | `d544e5951226af5f8f5f16c6c0622a7fe25edfe4194923804d13960d4b87a987` |

Codex image ID: `sha256:fb6c1e4f437e95950c633a0dfd1566e3769bb2e828ded6b21abe9da55a6f95d0`. Requester adapter tag: `aop-requests:release-c29f6965b6a1b3c2101746c326bcd3b444a03dcc`; exact image ID is in the acceptance table. Plugin/skills image tag: `aop-plugin-skills:509b2be08fd0ec13657fde84de99cdbf4e39100745d43b4b93e29db5ba3935d7`.

The generic plugin is in the development checkout's ignored task folder, has eight verified entries and is deliberately unbound (`office.invalid`, zero instance UUID). It contains no grant or private CA key. Use the existing [plugin README](../integrations/codex/plugin/README.md) to bind it to a newly provisioned destination instance. Do not transfer the QA-bound ZIP, a VM112 requester access file, identity or credentials to another instance.

## Installation and adoption checklist

1. The coordinator receives the **complete** frozen delivery directory through an authorized private transfer, verifies the manifest hash above and every listed asset before execution. Repository code, package and evidence refer to c29/366; a subsequent report-only commit is separate.
2. Before any real installation, obtain its explicit window, stop/drain as required, inventory configuration/operational schema and effects, take consistent backups, verify disk space and old-worker/provider capabilities. No automatic transfer of the active owner identity. Do not restore an older ChatGPT refresh token.
3. In a separately authorized destination window, the official local delivery path is supported: `bash /absolute/delivery/install.sh --update /absolute/delivery`. This was not executed on a company VM. An update does not provision requester grants, target access, policies or controlled offices. Publishing through the GUI update channel requires a later authorized RC with its release wrapper and hashes regenerated for that tag.
4. Map the **whole unchanged approved OFFICE_RULES** to structured automatic gates and authorized human attestations; refuse any unsupported mandatory rule. Check role assignment, exact-SHA revision semantics, requester visibility and the numerical capacities below. The lab's neutral policy is not the company policy.
5. Explicitly provision new minimum-scope requester grants and TLS trust for the correct instance, backend-only restricted editor/chief identities, protected branches, verified exclusive owner and clean controlled sessions. Fence every former capability before an ownership transfer; do not activate both old and new holders. Keep the adapter nonprivileged and separate from connector secrets.
6. The coordinator configures the actual target's dedicated non-root writer and forced-command receiver, fixed remote/branch, clean checkout, allowed/protected paths and limits; verifies the pinned SSH identity and excludes other writers. The target credential is read-only. Provisioning/verification of a real VM107 target is outside this lab task.
7. First prove an independently authorized harmless request: native discovery/policy, browser or MCP submission, clarification, ten-role handling, rejection/rework on the same issue, new PR, protected approval/merge, automatic publication, physical receipt and chief delivery. Check files, indices and SHAs at the real destination before allowing ordinary use. No real wiki document is created by this report.

## Reproducible regression and recovery

Versioned entry points: `tests/support/documentation-dry-run.ts`, `documentation-real.ts`, `documentation-workspace-smoke.ts`, `documentation-publisher-probe.ts`, `documentation-owner-recovery.ts`, and `deploy/publisher/test-receiver.py`. The shared fixture is `documentation-environment.ts`; it requires its explicit task marker and private synthetic provisioning. They are **test utilities, not company migration commands**. No fixture credentials are committed. Set `AOP_DOCUMENTATION_QA` only to the fixture root defined by that helper and use a fresh bounded `AOP_DOC_RUN` per complete dry run; never reset an old operational ledger to rerun it.

On the provisioned, quiescent Linux fixture with its pinned CA and supported Node/npm tools, the actual commands used for the final general suite and receiver were:

```bash
node --import tsx --import=#tests/css --test tests/*.test.ts
python3 -B deploy/publisher/test-receiver.py
```

Run the integration helpers using the same `node --import tsx` loader only after provisioning their isolated Forgejo/SSH/Docker fixture, correct TLS trust and explicit opt-in. The real-agent helper requires an authorized ChatGPT shared login and exclusive broker custody; stop/drain the ordinary test broker first and restore it in a `finally` path. Never run two brokers against the same rotating credential store. A manual Desktop/company-client acceptance remains distinct from native `app-server` evidence.

Expected fault behavior: issue remains open and delivery incomplete after merge while publication is pending; a lost reply or save failure reconciles the already existing physical receipt. Dirty/divergent remote/checkout, changed preimages, ambiguous external effects, a foreign owner, failed authorization or missing gates block dependent operations. Resolve the cause and resume the same request; do not force a success or recreate the issue/merge. When ownership is uncertain, stop/drain and isolate the old holder, revoke all controller/editor/chief capabilities and verify denial before an explicit fenced transfer. Preserve attempts, issue and PR history.

Prefer fixing forward. An old binary cannot open operational schema 2; swapping its image is not a safe downgrade. A compatible application can resume verified pending effects after a graceful restart. Restoring a consistent backup additionally requires fencing and reconciling all tracker/publication effects since that backup; stale whole-ledger and same-request pre-merge backups were both rejected in the regression. Do not rewrite Git, delete issue history, blindly restore the ledger or roll back the published checkout. Content correction is another approved PR/publication.

## Explicit limits and remaining adoption gates

- First finite profile: Forgejo, one controlled office/binding, create/update Markdown pages and indices. No rename, delete, bulk migration, native trackerless mode or universal workflow language.
- At most 32 changed files, 1 MiB per file, 4 MiB per change set; binary upload chunks 24 KiB, literal model chunks 16,000 UTF-8 bytes; transfer store 64 MiB/512 blobs. Existing unrelated files are not included in the change set.
- Recovery inventory is bounded at 100 requests per pilot binding. Provider PR/review reconciliation requires a response of **fewer than 50 records**; reaching that bound blocks with `RECONCILIATION_LIMIT`. Do not interpret this as 100 successful two-PR cycles or unlimited operation. Preflight the actual repository's history and retention/adoption strategy; an exceeded bound is a NO-GO, not permission to drop history.
- The company policy's semantic completeness, real physical publication, writer custody, actual capacity and manual installed-client trial are not certified by synthetic tests. New controlled sessions cannot erase private content already present in an old conversation.
- One optional legacy HTTP fixture test remains unexecuted. The full actual-agent chain is version 365; 366's workspace change has targeted actual-Codex/kernel evidence plus the complete deterministic and general regressions, not another full ten-agent run.
- No production secrets, database or credentials are synchronized between environments. No RC is published here; GUI-based installation elsewhere awaits a separately authorized release and adoption window.

## Cleanup and final state

All task controllers and ten synthetic agent containers are stopped/removed, and the task adapter is removed. The isolated Forgejo process is stopped; its synthetic database/repos, receiver receipts, ledger, source, full transcripts and private provisioning are preserved for inspection. Superseded candidate and empty clean-install directories 362–365 were removed only after task/path/empty-state checks; manifests remain archived. Frozen 366 remains. Ephemeral completed credential recovery journals were removed only after checking former-principal-denial proofs; active private fixture configuration is retained.

Ordinary Office/Forgejo/Nginx are active. Final `/api/health` and `/login.html` checks returned **200**. The operational test database reports `quick_check=ok` with no uncertain effects. The protected original checkout remains at `2721aa2c2994dde1048c33aa5f7d71bb42fdaf75` with its **413 pre-existing paths** unchanged by this task. Nineteen unrelated policy-blocked historical temporary directories were not touched. No background agent or task from this candidate is left running.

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
