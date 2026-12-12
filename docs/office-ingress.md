# Office requester MCP — implementation and qualification

Contract: P1-2026-12-03, executive plan revision 2. Baseline main
8595d9c48185e8e19ca52ec6140d103d078128d7 / 0.1.348. Branch:
`codex/office-request-ingress`. Execution date: 3 December 2026.

This is the single operational record for this change. The final acceptance results are
recorded below; intermediate failures are not readiness evidence. The initial mandate excluded RC and merge. On 4 December 2026 the user explicitly authorized a complete audit, merging all pending branches and publishing the next RC only after green gates. Company updates, personal Codex configuration and migration of office instructions remain outside this task.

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
| Command | 64 KiB |
| Private backend response / serialized MCP response | 256 KiB / 1 MiB |
| Approved policy guidance | 64 KiB UTF-8, preserved verbatim; invalid Unicode rejected |
| Text / title / criteria | 16,000 / 200 / 20 entries of 500 characters |
| Pagination | 50 authorized objects; no unauthorized cursor |
| Rate / concurrency | 60 per principal per minute / 4 active calls |
| Network timeout | 10 seconds |
| Provider response / protection audit | 1 MiB / 256 KiB |
| Default token lifetime | 24 hours; operator may explicitly issue a revocable non-expiring machine grant with `--no-expiry`; browser grants remain bounded |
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
`integrations/codex/plugin/skills/office-request/SKILL.md`. It contains no office rules or credentials;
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

## Real Codex qualification, 3 December 2026

The user explicitly authorized a real-agent run on VM112 and at most three supporting reviewers,
then requested that work stop. This section supersedes the earlier real-LLM exclusion for this
qualification only. Baseline remains local `975c8fc` / `0.1.354`; the fixes and real-test harnesses
from this run are **uncommitted**, with no push, merge, tag or release.

The VM identity was checked through the pinned Proxmox access before each guest operation:
VM112, UUID `c8ef6d26-1abd-4ac6-8723-82266fb8f7e8`, IP `192.168.1.52`.
The user connected shared ChatGPT authentication. No API key, company host, real wiki, existing
Office agent or personal connector was used. Ten temporary Docker workers used fresh private
workspaces/homes and one shared-login broker. The ordinary Office was stopped while the test
backend owned that broker. Forgejo and Nginx of the ordinary installation were preserved.

Real execution exposed integration gaps that deterministic fixtures had missed:

- The real Unix hook router omitted `/office/workers/requests`.
- Codex did not forward `AGENT_OFFICE_CONTROLLED_REQUESTS` to its MCP child.
- The internal client omitted the requests path and timeout from its transport tables.
- Controlled instructions/approvals still referenced unavailable legacy tools and a Git relay.
- Reviewers needed bounded artifact contents pinned to SHA/digest, not metadata alone.
- Peer reply correlation IDs could be mistaken for controlled business request IDs.
- Saved PTYs could bypass controlled container revalidation.
- CLI shutdown exited after 300 ms without awaiting provider lease release. Shutdown now returns
  an idempotent promise; the CLI awaits it and reports a failed/expired drain as failure.

New focused tests exercise the real MCP client through `startHookServer`, invalid credentials,
TCP rejection, artifact digest/UTF-8/size and revocation/revision races, child environment,
peer context and awaited shutdown. Final Linux suite: **1,027 PASS, 0 FAIL, 5 optional SKIP**
(1,032 tests). TypeScript and final client/server build passed. The optional skipped suites are
not reclassified as passed by this run. Initial failures from missing QA Git metadata and an
incomplete pause-persistence test context were corrected before the final complete rerun.

The actual pilot used Codex CLI **0.171.0**, `gpt-6.1-terra`, and ten distinct root sessions:
one chief, three writers, three analysts and three editors. Request
`c52c5b22-3940-44a3-ac47-ae56a634c0cf` produced 18 correlated colleague replies, no failed
peer requests and no internal-subagent substitutions. Both drafts were staged by the writing
lead after receiving the two authors. Twelve individual attestations cover the two review rounds.
The first PR was closed on rejection; the same issue continued with old approvals invalidated.
The second PR was merged and publication verified before the issue closed. Delivered artifact:
`9b46ce07462b7544de5ec0902f7a37e946fca73c`, SHA-256
`de5a55a7eeeeec10274733417be41e36446ff9744fb50cd722d804ab16d30331`.

The harness submitted through the external MCP SDK and otherwise observed the ledger/provider;
it did not call positive merge/deliver/complete transitions. Role-negative probes were rejected.
This supports autonomous completion causally through authenticated workflow, ledger and Forgejo.
**Evidence limit:** the last retained chief prose predates merge. The harness closed after detecting
issue closure and delivery; the final raw tool-call transcript was not retained before cleanup.
It cannot be quoted as a complete terminal transcript. Reviewer attestations also explicitly state
that the authors' underlying peer replies were not independently accessible to every reviewer;
ten-person participation is corroborated by the combined session and peer evidence.

A native external Codex CLI independently used the five read tools through a separate nonprivileged,
read-only adapter container and a verified HTTPS test proxy. It reported not-attested before delivery
and attested-as-of after delivery. A CA-signed server leaf and explicit test CA trust were used;
certificate checks were never disabled. Real Codex external submit/link/clarify and Codex Desktop
remain untested; SDK tests cover their protocol paths. The raw `/git` probe returned 400, so it is
not claimed as proof against a well-formed Git operation; repository/tool bypass and wrong-role
probes returned 403, and wrong worker identity 401.

The restart retained ten genuine PTYs and all ten CLI session IDs while replacing all ten container
IDs and rechecking the controlled catalog. A separate real CLI SIGTERM test exited 0 after
2,076 ms with the remote holder released. Synthetic cold-owner recovery also revoked the former
principal/tokens and advanced generation through CAS before the successful restart; no blind lease
reset was used. These recovery credentials belonged only to the isolated test Forgejo.

Cleanup removed the isolated Forgejo accounts/repositories, proxy/adapter, all 40 worker identities
from the attempted runs, their homes/drops and disk scratch, and the QA namespace. The original
bridge was restored, preserving the user's shared login and any refresh. Both original HTTPS
endpoints returned 200; six QA ports were closed. Ordinary VM112 remains **8595d9c / 0.1.348**,
with the same seven configuration-table contents/hash, private configuration hashes, original
plugin container and Forgejo/Nginx PIDs. Office alone has its expected new PID after restart.
The root-only recovery backups remain. Two Windows transports (394,962,518 bytes) were removed
using the reviewed `Cleanup-RealAgentArtifacts.ps1`, with preflight hashes and postflight checks.
All 413 pre-existing graphics/delivery paths and the main checkout were unchanged.

Local sanitized detailed evidence: `AI/EXECUTION/real-agent-evidence.json`, `real-postflight.json`
and `real-cleanup-windows.json` in the dedicated worktree. Three supporting reviewers checked
pipeline, security and evidence; they did not perform an independent VM execution. No semantic
quality guarantee, Desktop adoption, new release or company deployment is implied. Work stops here.

## External client follow-up — Desktop activation pending

User mandate: finish external CLI and native Desktop creation/modification, repeat the ten-worker
chain, retain the chief's complete transcript, then stop. This follow-up is **not complete**.
The current isolated instance is `06498e58-3fba-4271-bd34-2de105fddfc1` on VM112.
The CLI has exercised all eight tools over verified LAN HTTPS: submit, replay without duplication,
clarification to revision2, link to an existing issue, reads and no false delivery while chief paused.
The clarification was independently checked on the actual tracker. Only its synthetic grant was
revoked afterwards. Detailed non-secret evidence: `AI/EXECUTION/DesktopClient/cli-mutation-evidence.json`.
The first noninteractive CLI attempt correctly required write approval; the three explicitly
user-authorized request tools were then preapproved only for this test server, preserving all
backend scope/role restrictions and other client settings.

A temporary native MCP entry `office_ingress_qa` was added to the existing desktop config;
its precise reversible patch is local and no token was added to config.toml. The stdio transport
proxy connects to the dedicated adapter over HTTPS with an explicit QA CA. Windows protocol
initialization/listing succeeds, but these SDK probes are **not** counted as native Desktop calls.
The current chat's native tool catalog still has no Office tools. User was asked to reload the
MCP connection in Desktop and reply ready; no response yet. The main chain remains paused until
that test can be performed honestly. No alternative script call is relabeled as native Desktop.
A bounded VM recovery guard restores the ordinary Office after 30minutes of unanswered external-ready
state; it exits when the chain marker exists. Before resuming, check `desktop-wait-expired.json`.
The new backup is `/var/backups/aop-request-external-20261203`; shared login remains in place.

The pilot harness now waits for the chief's actual final turn and copies the full root JSONL before
stopping. That improved capture is not yet exercised in this follow-up. No merge/push/release or
Second Brain changes. Existing main/graphics preserved. Resume from the handoff, not old cleanup scripts.

## 4 December 2026 — native Desktop and full transcript qualification

This section supersedes the pending follow-up above. The native Desktop tool catalog became available
after a full client restart. The actual `codex-mcp-client / 0.173.0-alpha.4.1` made nineteen calls across
all eight tools. It created a new request, replayed it without duplication and persisted a clarification
verified independently on Forgejo. A stale revision, unauthorized office and unauthorized issue link
were rejected. Positive link was already verified with the external Codex CLI0.171.0. Native Desktop
also read the chain's attested delivery and subsequently its closed issue. SDK scripts are recorded
separately and are not represented as native tool calls.

The repeated ten-real-worker request was `19f52ec7-954c-46d8-bada-e4f6f4ba5054`, issue3, in a synthetic
Forgejo repository. A test-driver readiness error required restarting the observer, preserving identities,
ledger, homes and sessions. Two revision2 peer requests were interrupted and remain explicit errors.
The ordinary GUI prompt path correctly refused an uncontrolled resume. A normal requester clarification
created revision3, invalidated the obsolete approval and was explicitly adopted by the chief. This is
not claimed as uninterrupted execution or automatic recovery without requester input.

Revision3 produced eighteen peer replies with no peer errors, all ten genuine root sessions and no
internal subagent substitutions. PR5 was rejected and closed; the same issue was reworked; all six
reviewer attestations were renewed; PR6 merged; publication and criterion evidence were recorded before
issue closure. Thirteen attestations exist across the whole run: one obsolete revision2 attestation and
the two complete six-reviewer rounds in revision3. The chief's authenticated merge/deliver/complete
calls and results are preserved independently of source-text patterns in its tool code.

The complete chief JSONL is retained locally: **860054 bytes, 385 records**, SHA-256
`7b0186c655b900147259af34fb92e67fe6ac98e0174063e1a3b1fb005599203b`. It was compared byte for byte with
the stable canonical session after the final turn; the readable derivative retains all messages and
tool inputs/outputs. Fourteen evidence files were transferred and hash-checked before cleanup. The
full final response is now available, rather than inferred solely from the ledger/provider.

**Open clarity finding:** the chief confirms the merged PR, artifact and closed issue but expresses
uncertainty because the final technical field is `execution: stopped`. Technical execution, tracker
facts and attestation remain distinct, yet this wording produces an ambiguous final explanation.
Technical publication/completion is demonstrated; an unambiguous chief conclusion is not. No product
contract/prompt fix was made during this test-only follow-up, and this result is not a blanket release
approval. The synthetic artifact's final commit is `01962104f2d57fbd12188459d98242c365702f13`, digest
`844cd14d1f2210d9408e47ace9cb8ac8dc70f055a2a63414b901f771873e36bb`.

The QA namespace, adapter/image, twenty owned scratch identities and eleven existing homes were
removed after export. Ordinary VM112 is back on8595d9c/0.1.348 with unchanged configuration contents,
private-config hashes and original plugin container; shared ChatGPT login is preserved. Office and
Forgejo HTTPS returned200; all six QA ports are closed. Nginx's PID differs from the historical3December
baseline, but its start preceded this day's QA launch. Only the temporary Desktop server tables and
two requester files were removed; other Desktop settings were compared semantically. No company host,
Second Brain, commit/push/merge or release was touched. Detailed local report and transcript:
`AI/EXECUTION/DESKTOP_CHAIN_20261204/REPORT.md` and `CAPO_TRASCRIZIONE.md`. Stop and await the user.

## Completion clarity correction — 4 December 2026

The user authorized correcting the clarity finding above. A shared, non-persisted `completion` view
now accompanies executor and external status/delivery responses. `completion.state` is `completed`,
`pending` or `uncertain`. A completed result requires current matching tracker facts, reconciled
closure and consistent artifact/PR/publication/revision/criterion evidence. Technical `execution`
and `technical` fields retain their existing meaning. There is no new database column, migration,
business authority or permission. Cached listings explicitly require a fresh read before confirming
completion. Manual closure, a finished turn, stale approvals or unavailable facts cannot create a
completed result.

Agent reads and terminal `deliver`/`complete` responses observe the tracker and recheck identity and
sequence after the await. Shutdown tracks the whole response observation before closing the ledger.
The policy response explains this contract separately from the approved office policy/hash.

Eight new focused tests cover positive completion, false completion, changed evidence, tracker
unavailability/reopening, revocation/revision races and in-flight shutdown. Final Linux qualification:
**1035 PASS, zero FAIL, five optional SKIP**, 1040 tests; both typechecks and client/server builds pass.
The real Forgejo/MCP vertical also passes, including reopening after completion. Earlier missing or
newline-normalized graphics fixtures were corrected in the QA transport without weakening validators;
an initial delivery-response uncertainty was fixed by observing terminal delivery responses too.
Previous intermediate logs remain explicit evidence, not reclassified passes.

A fresh ten-real-Codex-worker chain on isolated VM112 completed without driver interruption or manual
workflow intervention: eighteen peer replies, no failed peers, first PR3 rejected/closed, same issue
reworked, six attestations renewed, PR4 merged, publication/evidence verified and issue closed. Both the
chief's authenticated complete response and the external MCP observation say `completion.state: completed`.
The actual final chief message begins: “Office request a8885051-976f-40fe-955f-52121257cf9a, revision 1,
is completed.” Its previous hesitation about technical `stopped` is absent.

Complete canonical transcript retained:630102bytes/249records, SHA-256
`6d95c9ec84f43f898f4e0bb79de27cd5a61ab85d74cac1ff503559d6eada5620`. Eighteen evidence files were
exported over verified TLS and checked by hash; eight qualified source digests match the local files.
The readable transcript and version-specific report are local at
`AI/EXECUTION/COMPLETION_FIX_20261204/CAPO_TRASCRIZIONE.md` and `REPORT.md`. Existing Desktop qualification
is preserved separately; this follow-up does not claim another native Desktop run. No company host,
real Second Brain, Git promotion or release is included. Test resources are cleaned and ordinary VM112
is restored with its shared login preserved; await a separate instruction for promotion/release.


## Habitual VM112 deployment — 4 December 2026

User-authorized full qualified worktree deployment to the ordinary VM112 installation. Local build0.1.354 uses base975c8fc plus qualified WIP (sourceSHA25618daf187d4110ca62bcb4858c47231291014fef121d95b51450d9129a6bbab8c), rather than claiming a clean commit. Managed activation, runtime/HTTPS digest checks and retained data/login checks passed. External requester ingress remains opt-in; no synthetic policy/requester/office was promoted. Recovery retains previous0.1.348 and root-only backup. Report/evidence:AI/EXECUTION/DEPLOY_LATEST_20261204/REPORT.md. No Git promotion/public release. Stop after deployment.


## Final audit and RC26 promotion — 4 December 2026

The user authorized three independent reviewers and promotion only after qualification.
Five concrete issues were corrected: clarification-command capacity, browser account/session
revocation after awaits, replay after delivery/clarification capacity, Docker unavailability
being mistaken for adapter absence, and Git bridge response flush after client cancellation.
The old optional Forgejo role fixture now censuses its hooked operator in SQLite7, matching
the actual hook context while retaining the other legacy identities for compatibility checks.
No runtime guard or permission was relaxed to make the fixture pass.

The full Linux Node suite passed 1046 tests, with the separately exercised legacy Forgejo
role scenario being the only skip in that invocation. Server/client types and build passed;
release, adapter, SQLite upgrade/backup, Git flush and Proxmox provisioning suites passed.
The actual rootless adapter matrix passed clean install, upgrade, bad-image rollback and
crash recovery without exposing its private state. Packaged startup creates seven empty
configuration tables and leaves requester ingress disabled by default. The additional
role/Docker, PDF/OCR and tunnel results and public CI/asset checks are recorded in the
local audit report rather than inferred from the static review.

Fixture preparation errors (missing original Blender validator files, an unborn synthetic
Git checkout, overlong Unix socket paths and old role-fixture state) are retained separately;
they are not product PASS results. Original validator files were transferred byte-for-byte
and checked against their approved hashes; the test TMPDIR is a short task-owned path.
A minimal synthetic Git identity is only fixture metadata, never represented as release ancestry.

The ordinary VM contains no configured third-party account: provider boundary tests use
synthetic services, and PDF/OCR is also exercised in the actual shared image. Live Canva,
Drive, HeyGen and LinkedIn operations require user configuration and are not certified by
this audit. The finite controlled requester profile remains opt-in.

The protected graphics/delivery work in the original checkout and unrelated old worktrees
must be preserved. Only included branch refs may be retired. Stable release promotion is
excluded; RC publication and VM112 verification are recorded in
AI/EXECUTION/FINAL_AUDIT_RC_20261204/REPORT.md.


### Packaging follow-up

Public CI on3af26bf passed build/types and1042Node tests (five explicit optional skips),
but npm terminated internally during the metadata/pack step. Neither failed run published
an asset. The follow-up isolates first-party files in a clean staging tree and edits only
that tree's version/shrinkwrap metadata, avoiding npm metadata commands and traversal of
the pnpm adapter dependency installation. A real Linux pack/tar regression proves nested
private dependency files stay out and source manifests remain unchanged; packing the full
qualified application also passes. The public installer documentation now pinsRC26.
The old failed tag is retained as history; only a successfully published RC is installable.
