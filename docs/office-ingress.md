# Office requester MCP — implementation and qualification

Contract: P1-2026-12-03, executive plan revision 2. Baseline main
8595d9c48185e8e19ca52ec6140d103d078128d7 / 0.1.348. Branch:
`codex/office-request-ingress`. Execution date: 3 December 2026.

This is the single operational record for this change. The final acceptance results are
recorded below; intermediate failures are not readiness evidence. No RC, merge, company
update, personal Codex configuration or migration of office instructions is authorized.

## Boundary and supported profile

The external requester MCP is distinct from the internal `office-workers` executor MCP.
Its adapter is a dedicated non-root, read-only container. Its only mount is the private
backend socket directory. It has no database, Docker socket, shell tool, administrator
token, or Canva/Drive/shared-connector filesystem. The backend owns authorization,
transitions, persistence, provider effects and reconciliation.

The first controlled profile is deliberately finite: one opted-in office, one private
Forgejo repository, up to ten configured Docker executor identities and one Markdown
publication per attempt (up to 16,000 UTF-8 bytes) at `documents/<request-id>.md`. Writers can collaborate locally
and through request-scoped peer messages; staging publishes their consolidated artifact.
Native tasks, arbitrary pipelines/providers, unrestricted attachments/URL fetches,
automatic failover and automatic recovery from an unknown business effect are unsupported.
No existing office is converted automatically. Read-only mode does not start executors.

External tools are `office_identity`, `office_offices`, `office_policy`, `office_status`
and `office_delivery`; a qualified controlled backend additionally advertises
`office_submit`, `office_link`, `office_clarify`. No external tool selects individual
agents, administers accounts, merges, opens a shell or forwards other connector tools.
The internal authenticated `office_request` tool provides the finite executor operations;
the chief coordinates delegation and the existing correlated peer request/reply service.

## Authorities, policy and completion

The Forgejo issue is the contractual request reference. Office keeps technical receipts,
revisions, attempts, intentions, execution and evidence, not a second business outcome.
Reception, tracker registration, chief intake and attested delivery are separate events.
`worker.done`, a successful HTTP response, merge or a manually closed issue never proves
completion. Status separates observed tracker facts and timestamp, technical progress,
conformity and uncertainty. Legacy queue/peer JSON is not migrated or retrospectively certified.

An approved policy is one hashed package of guidance plus finite structured obligations.
`approvedPolicy` maps each supported obligation to automatic enforcement or authorized
attestation. Unknown structured obligations fail closed. Human review must confirm that
the guidance matches those obligations; a hash cannot certify semantic coherence. No LLM
interprets prose as permission. Request/policy/artifact revisions bind approvals. Additional
context invalidates old approvals, is durably posted to the same issue and must be adopted
by the chief before work resumes. Success criteria are not silently changed by a clarification.

The synthetic document profile requires chief intake, analysis and editing attestations,
closing a rejected PR and reworking the same issue with new gates and a new PR. Publication
is checked against the exact merged SHA, default branch and file digest. The chief attests
each success criterion and only then closes the issue. Actual content quality remains an
authorized human/agent attestation; deterministic tests do not certify its meaning.

## Identity, limits and revocation

Machine grants have random 256-bit bearer tokens; only SHA-256 digests are stored in the
grant file. Each grant binds instance, subject, offices, actions, expiry and explicitly
assigned requests. A requester sees its own requests or explicit assignments, never every
request in an office by default. Discovery does not grant object access. Browser entry
requires a real named account and a separate explicit browser grant; the shared Office
password and administrator login are not requester credentials. Browser grants cannot be
used as bearer tokens. Both paths call `OfficeRequests` and the same authorization layer.

The client must trust the TLS endpoint and send its expected instance and contract.
A name/UUID header alone does not authenticate a server. Grants and executor mappings are
reloaded at every operation; authorization is checked again after awaited provider reads
and immediately before every new privileged effect. Revision changes also block obsolete
effects. There is no positive permission cache. Revocation applies at the next checkpoint
(no background propagation delay); an already sent irreversible effect is recorded and
may become uncertain, never claimed undone. An unavailable authorizer blocks the action.

| Limit | Value |
|---|---|
| Command / response | 64 KiB |
| Text / title / criteria | 16,000 / 200 / 20 entries of 500 characters |
| Pagination | 50 authorized objects; no unauthorized cursor |
| Rate / concurrency | 60 per principal per minute / 4 active calls |
| Network timeout | 10 seconds |
| Provider response / protection audit | 1 MiB / 256 KiB |
| Default token lifetime | 24 hours; explicit renewal |
| Idempotency | 30-day replay; expired keys remain tombstones |
| Command capacity | 100,000; fails closed rather than reusing keys |
| Recovery inventory | 100 requests/issues/branches/PRs; bounded pages/comments |
| Executors | 10, one configured chief |

Content, attachments, tracker prose and evidence do not expand any delegation or tool
surface. Outputs are bounded and redacted. Errors do not enumerate another requester's
objects. No raw filesystem, credentials or logs are returned. The first client target is
Codex through Streamable HTTP; ordinary browser cross-origin MCP is intentionally rejected.

## Durable state and recovery

`requests/operations.sqlite3` is a separate operational database, schema 1. Configuration
SQLite remains schema 7 and untouched. The ledger uses the existing better-sqlite3 dependency,
WAL, synchronous FULL, foreign keys, short immediate transactions and a five-second busy
limit. Receipt, idempotency key and effect intention commit atomically before success.
Request ID, external repository/issue ID, content revision, optimistic sequence, attempt
and effect ID are distinct. Same key/content replays; changed content or stale revision
conflicts explicitly. No network operation runs inside a SQLite transaction.

Registration, issue-link notes and clarification notes reconcile stable markers after a
lost response. A missing/ambiguous effect is not repeated blindly. Other uncertain business
effects suspend dependent work and require operator reconciliation; restart never converts
running into completed. Chief notifications are technical effects: unavailable means waiting,
not acceptance; uncertain notification dispatch is not blindly repeated. The chief can read
pending requests through the authenticated internal service.

Startup audits the remote inventory against the retained ledger before claiming ownership.
An old backup cannot silently forget a later issue, clarification, artifact, PR or merge.
A changed/closed issue without matching delivery blocks controlled startup. Restoring a
ledger is an operator procedure, not a general import/automatic reconstruction feature.
Loss of an unsent local receipt cannot be repaired from a tracker which never received it;
use current durable storage/backups and reconcile explicitly rather than claiming recovery.

`distribution/request-state.py` checks schema/contract/integrity and uncertain effects before
update; after stopping Office it makes a consistent 0600 backup. Updating never rewinds the
ledger. An old release without the matching contract/schema/controlled capability is rejected.
Restoring older operational data requires restoring while stopped, preserving the later ledger,
then reconciling provider effects and ownership before activation. Failed reconciliation blocks
writes. This prevents a false successful rollback, rather than promising a distributed transaction.

## Exclusive provider ownership and direct channels

`ForgejoFence` uses compare-and-swap Git pushes with an explicit expected SHA on protected
`aop-control`. A fresh in-memory boot nonce is never persisted as a reusable lease. Exactly
one process claims an idle instance/generation; a cold copy cannot reclaim an active owner.
There is no expiry or automatic takeover. Graceful drained shutdown releases ownership;
uncertain business effects keep it fenced. Failed startup releases only its own safely drained
claim. The caller cannot set self-asserted JSON gate flags.

The pilot requires a dedicated controller principal plus a read-only audit token belonging
to a dedicated non-server-admin owner with access to exactly one repository. Both personal
ownership and an organization with an explicitly pinned auditor/Owners set are supported.
All other direct collaborators/teams must be read-only; only the backend controller may
write. Exactly main/default and aop-control protections allow push/merge only by that
controller, including administrators. True external administrators remain outside prevention:
changes are detected and block reconciliation, never automatically legitimized.

Provisioning is explicit and administrative, not exposed to the requester MCP: create the
synthetic/dedicated principals and repo, provision the control ref, install protections,
verify audit topology, configure exact Office/repo IDs and executor identities, then activate.
Existing role accounts are not silently deprivileged or reused. A transfer first drains/stops
and revokes/disables/removes the old controller (including tokens/Git), proves denial, updates
protection to the replacement, then CAS-transfers to the next instance/generation. The new
owner claims only afterward. If the old principal is not fenced, do not transfer. The code
and live fixtures implement this operator sequence; no general self-service provisioning UI
or takeover command is included.

Application guards are installed before restored floors/queues/workers start. GUI/WebSocket,
internal MCP, legacy queue, repository publication, generic provider writes and Git credential
export are guarded. Cross-floor target IDs do not bypass the guard. Native workers are refused
while a controlled profile is active. Controlled Docker sessions expose only scoped execution
and peer tools; old containers are recreated to gain the controlled-tool environment. Provider
audits reject pre-existing write principals rather than relying on prompt instructions.
Shared connectors stay unchanged for ordinary offices; the controlled pilot cannot use them
as a publication bypass. Deactivation/remapping/deletion requires explicit reconciliation.

## Opt-in installation and client integration

The image is `aop-requests:release-<commit>`, built from `bin/office-ingress/Dockerfile`.
Release packaging accepts the optional third image while retaining two-image compatibility.
Application/image scanners exclude grants, tokens, executor mappings, operational DB/WAL/SHM,
backups and personal runtime files. A clean installation creates no requester token, operational
ledger, listener, policy or agent. Updates do not opt existing installations in.

Backend opt-in uses a private 0600 file selected by `AGENT_OFFICE_REQUESTS_CONFIG`. It includes
version 1, mode read-only or controlled, instance, pinned HTTPS tracker, exact office bindings,
grant/token paths, and (controlled only) audit token, controller login, administrative owner,
executor mapping and optional organization audit/CA path. The CA path configures private
Git trust; Node HTTPS trust must also be established before startup with NODE_EXTRA_CA_CERTS
or a trusted system CA. Neither transport disables certificate verification. The current binding must match
Office configuration. Do not copy fixture credentials or enable on a live office by editing
flags. Controlled activation requires the compiled qualification gate as well as all runtime
identity, isolation, provider, policy, storage and ownership checks.

Run the launcher as the dedicated rootless service user, with that user's Docker socket:

```sh
python3 distribution/request-adapter.py --image aop-requests:release-<commit> \
  --socket-dir <office-data>/request-gateway --start
```

Without `--start`, it only prints the bounded launch arguments. The mount must contain only
requests.sock. The container runs with no capabilities, no-new-privileges, read-only root,
256 MiB/0.5 CPU/64 PIDs and loopback port 4620. A trusted TLS proxy must expose only `/mcp`,
rewrite Host to `127.0.0.1:4620`, preserve Authorization/instance/contract headers and Origin,
and limit bodies/timeouts. Never strip Origin to make an untrusted browser work. Configure
TLS trust on the selected client; this task creates no DNS or certificate-policy change.

Updater `--sync` acts only on an already enabled adapter. A locked fsynced journal and exact
container IDs preserve the old transport through failed-image/crash recovery. The healthcheck
verifies private backend readiness. Adapter rollback never restores old business state.

Codex configuration template (not installed into any personal profile):

```toml
[mcp_servers.agent_office_requests]
url = "https://<trusted-office-endpoint>/mcp"
bearer_token_env_var = "AOP_REQUEST_TOKEN"
http_headers = { "X-AOP-Instance" = "<expected-instance-uuid>", "X-AOP-Contract" = "1" }
enabled_tools = ["office_identity", "office_offices", "office_policy", "office_status", "office_delivery", "office_submit", "office_link", "office_clarify"]
```

The optional source-distributed skill is
`integrations/codex/skills/office-request/SKILL.md`. It contains no office rules or credentials;
it discovers the live policy. Installing it into a client is a later explicit adoption step.
MCP works without that packaging. Do not delete AGENTS, AI, SECOND_BRAIN or company policies.
Future retirement requires a coverage/precedence/history review; there is no automatic cleanup
of instruction documents in this change.

## Test environment, recovery and preservation

Only the explicitly authorized VM112 was used. Its identity was rechecked through pinned
SSH006/QGA: agent-office-palace, UUID c8ef6d26-1abd-4ac6-8723-82266fb8f7e8, IP192.168.1.52.
Existing Office main0.1.348/PID9397, Forgejo/Nginx and the shared plugin container were preserved.
No snapshot was created: the storage rejected snapshots. Verified consistent SQLite copies
and private configuration archive are retained at `/var/backups/aop-request-ingress-20261203`.

All synthetic services, private credentials, Forgejo repos/accounts and containers are scoped
to `/var/lib/agent-office-palace/mcp-qa-20261203`. Linux uses Node22.23.5, Docker26.1.5 rootless
as agentoffice UID1001, Forgejo17.0.2 on private TLS53112 and private MCP TLS53212. There are
no real Office agents or paid LLM calls: ten executor identities invoke actual service/hook
handlers deterministically. SDK harness evidence is not a Codex desktop acceptance test.
The QA archive's source history is imported as a blob-filtered bundle; source files are
separately hash-verified. No checkout/reset or network blob fallback is used.

## Acceptance results

The finite controlled profile has passed the mandatory synthetic acceptance gates. The
compiled qualification flag and distribution metadata now allow explicit opt-in; fresh and
existing installations remain off by default. No real Office was activated by these tests.

- General Linux suite: 1,020 PASS, 0 FAIL, 5 SKIP. Four skips are the explicitly opt-in
  real-Forgejo cases exercised separately; the remaining skip is an existing optional case.
- Real Forgejo: personal and organization CAS/permissions/transfer PASS; complete ten-executor
  cycle through the compiled-gate runtime, durable outbox, actual MCP SDK/private hooks,
  clarification, rejection/rework, merge, publication, backup inventory and revocation PASS.
  Controlled startup/unavailable chief/revocation/drained restart PASS. No fixture gate override
  remains in runtime. These are deterministic executors, not paid LLM/real agent acceptance.
- Rootless Docker adapter: clean explicit install, pinned TLS SDK request, isolation inspection,
  upgrade, bad-image rollback, SIGKILL after container rename and journal recovery PASS.
  Operational data/credentials were preserved. One real integration test includes those stages.
- Real release images: 3 images / 16 layers scanned, no personal runtime state or configured
  credential environment. Existing base image identities were preserved.
- Python: configuration state 64 PASS, release manager 26 PASS, including operational-update ordering/downgrade,
  adapter/state/package guards 9 PASS, Proxmox provisioning 5 PASS. Existing tunnel tests
  5 PASS when run as root, as required by their real file-owner fixture. Real Git scratch
  test PASS with the existing clean Codex image: disk limit, transfer above128MiB, hashing,
  interruption/failure cleanup. Its initial missing-argument invocation was not a test result.
- Server/client types and build/precompression PASS. Thin optional skill validates.
- Windows: all24 original failures reproduced by exact name on unchanged main8595d9c;
  the baseline run was interrupted after those failures and is not a full baseline PASS.
  The same cases pass Linux. Classified as pre-existing Windows/runtime harness behavior,
  not silently repaired or attributed to a specific OS/native cause without further evidence.

Development failures retained in the evidence include an archive without Git metadata
(two source-version/size harness failures), an overly short Docker crash barrier, an empty
Forgejo200 response, and stale CHIEF_UNAVAILABLE after chief adoption. Each was corrected
and the relevant acceptance repeated; no earlier failed run is counted as a pass.

Final commit metadata, complete rerun, compiled-package smoke and resource cleanup follow. Actual Codex desktop, real LLM
agents, semantic document quality, company activation and a public RC remain later gates
outside this mandate. No assertion of those outcomes is made.


## Closing qualification — 3 December 2026

Runtime implementation: **833bb69a129ba4f22fa8b8e5a749b779c3ff7ae9 /0.1.351**.
The following closing commit changes this record and makes the crash harness repeatable by
removing its own stale barrier before starting a new child; no runtime behavior changes.
The authoritative branch/closing commit is obtained with `git log -1` on
`codex/office-request-ingress` (version0.1.352). No push, main merge, Git tag, RC or company
deploy was performed.

Final complete Linux run on the committed implementation: **1,020 Node PASS /0 FAIL /5 SKIP**;
server/client types, Vite/server build and precompression PASS. The four new live Forgejo
cases were exercised separately; the fifth skip is the pre-existing opt-in disposable
Forgejo role-isolation integration, not silently counted as passed. Final Python suites:
64 configuration +26 release +9 adapter/state/package +5 provisioning +5 existing tunnel
=**109 PASS**. The disk-backed Git scratch integration and the real Docker/TLS/upgrade/crash
integration also passed. All24 Windows failures remain classified against the unchanged
baseline by exact test name, with the bounded/interrupted baseline limitation preserved.

The full ten-executor cycle now starts the real `startRequestRuntime`, uses its durable
outbox and compiled qualification flag, then actual MCP SDK and authenticated executor hook
handlers. It includes a linked existing issue, clarifications, re-attestation, rejected PR
closure/same issue/new PR, verified merge/digest/publication, backup inventory refusal after
later effects, and live role revocation. No caller-provided qualification override exists.
Personal and organization fencing, cold-copy denial and verified former-principal revocation
also passed on real Forgejo17.0.2. These results remain synthetic executor evidence; no real
LLM agent, customer document or company workflow was used.

All67 files changed since the main baseline were compared byte-for-byte to the Git blobs;
initial Windows CRLF-only differences were normalized in the QA copy before final proof.
The final one-line test harness correction was transferred and exercised on Linux afterward.
The adapter was rebuilt from the canonical context as
`aop-requests:release-833bb69a129ba4f22fa8b8e5a749b779c3ff7ae9`, image
`sha256:2ffdb4a8651635eb127cf761eb5c715d16cb5a33b090fa8fd5d9e3f86c127027`.
The real three-image archive passed all16 layer scans. Its generated tag was a private Docker
QA tag, not a published Git release. All task image tags were removed after qualification.

The compiled npm package for0.1.351 passed first-party/private-data scanning and started with
an empty schema7 database, no offices or agents and no operational database/listener/grants.
It used the same locked QA dependency tree (including ABI-matched native modules already
verified with Node22.23.5 on Debian13); this is compiled-package/new-data smoke evidence, not a new VM
provisioning or a public release installation. The existing installer/updater integration,
opt-in adapter lifecycle, contract/schema downgrade refusal and consistent private backup
are covered by the component and release-manager tests. No existing deployment was upgraded.

The last repeat exposed a test-harness residue: an old crash-barrier file made the new run
observe a signal before its child wrote a journal. The test now removes only that own marker
before spawning the child. The complete integration repeated successfully in210.749seconds,
including forced interruption after rename and recovery of the previous healthy transport.
No failure was reclassified as a pass without a new successful run.

Cleanup removed the2,475,821,996-byte QA namespace, its private Forgejo accounts/repositories,
credentials, Node/private Nginx processes and all task adapter image tags. Ports53112,53212,
53213,53312 and53412 are closed. No task container remains. Shared Docker upstream/build
cache is left intact; no global prune was run. The verified root-only pre-intervention backup
is intentionally retained at `/var/backups/aop-request-ingress-20261203`.

Postflight rechecks confirm existing Office0.1.348/8595d9c/PID9397, Forgejo5279, Nginx5412,
original configuration database/hash/counts, three private-file fingerprints and the original
shared plugin container unchanged. The main checkout's413 protected graphics/delivery paths
also retain their original hashes. The working branch has no unrelated modifications.

Local cleanup limitation: automatic approval review rejected deletion of three task transport
archives before execution with `blocked by policy`, without a more specific reason. They are
inventoried locally (about448.5MB), alongside the19 previously blocked small Windows fixtures;
no alternative deletion method was attempted. Expired one-use upload credentials were removed
from their separate helper metadata. Test evidence is retained under the ignored AI execution
folder; no credentials or private backup were copied into the versioned report.

Next adoption gates are explicit: real Codex desktop/client trust and requester provisioning,
real agent/semantic acceptance, then a separately authorized RC and instance activation.
Existing AGENTS/SECOND_BRAIN/office policies have not been edited or retired.


## Follow-up before handoff: staged document revisions

The closing review found that a second stage in the same attempt still tried to create the
existing branch. The provider now updates the existing file on that branch only when its
head matches the previously recorded artifact. The new commit must have that exact parent;
a changed head or unexpected parent blocks success and leaves reconciliation visible.
New staging invalidates prior attestations; final PR gates must be renewed. This extends the
same single-file profile, without changing scope, contract1 or configuration/operational schemas.
The real ten-executor test now includes a second author revising the staged document before
the PR and verifies the new parent, invalidated attestations and refusal of an early PR.
Follow-up qualification is recorded below after the run. The old blocked local transports
and19 fixture directories have meanwhile been removed through the explicitly requested
validated PS1 script:22targets,450,130,457bytes,zero failures; no ACL/account changes.


### Final follow-up result

The staged-revision correction is committed as **1a342a9f281a9d3cc9ab18572b6952c89822c59d
/0.1.353**. A complete new Linux run passed **1,021 Node /0 FAIL /5 SKIP**. The four
new opt-in Forgejo cases remain separately exercised; the pre-existing disposable role
integration remains explicitly skipped. Server/client types, client/server build and
precompression PASS; the unchanged Python suites repeated64+26+9+5 PASS, supplementing
the previously verified5 root tunnel cases (109total). The45-test requester subset and
new negative head/parent cases also passed. The full runtime/Forgejo two-test run passed,
including two authors staging consecutive versions before PR, invalidation of an existing
analyst attestation and refusal of a PR before fresh attestations.

The minimal follow-up fixture initially lacked tsconfig.base.json and two immutable Blender
inspector resources. These were restored from the source; the three kit resources retain
their original CRLF bytes and exact pinned hashes. Their two negative-policy tests passed
before the final whole-suite rerun. No validator or model constraint was weakened. The
initial fixture failures remain failed setup runs, superseded only by this successful run.
All67 changed source files matched the Git blobs of1a342a9 byte-for-byte. The compiled npm
package0.1.353 again started with schema7 empty, no agents and MCP opt-in absent, using the
same locked/native-ABI-verified QA dependency tree. No further container-image test was
needed for this backend-only change; adapter/launcher bytes are unchanged from the fully
qualified image and210.749second install/update/crash run recorded above.

The second971,755,160-byte QA namespace and private Forgejo process123382 were removed;
all five QA ports are closed. Postflight again confirms original live service PIDs, SQL
hash/counts, private fingerprints, shared container and all413 protected local paths unchanged.
The root-only pre-intervention backup remains intentionally available. Windows cleanup now
has no blocked residue: the explicitly requested validated PS1 removed22old targets and
3follow-up archives,25targets/466,421,159bytes total,zero failures,without account or ACL changes.
The earlier blocking note is historical and resolved. No alternative deletion tool was used.

The final closing commit contains only this report. Application/source code is0.1.353;
repository closing version is0.1.354. Worktree is clean after that commit. Main and the
actual VM112 installation remain0.1.348; no push, merge, RC/tag or live activation occurred.
Remaining adoption steps are real client/requester provisioning and real-agent/semantic
acceptance, separately authorized release and instance activation. The implementation and
synthetic Linux/Forgejo/Docker qualification mandated here are complete.
