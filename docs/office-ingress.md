# Office request ingress — execution record

Contract: P1-2026-12-03, executable plan revision 2. Baseline: main
8595d9c48185e8e19ca52ec6140d103d078128d7 / 0.1.348. Work branch:
codex/office-request-ingress. Date: 2026-12-03.

**Status: partial implementation, production read-only. Not approved for a mutable pilot,
deployment or release.** The current environment has Node/SQLite but no Docker executable,
qualified Linux sandbox or isolated Forgejo service. Ubuntu is registered in WSL, but a bounded
read-only tool probe stalled without output and was interrupted after approximately 60 seconds.
Docker/Podman Windows executables were also not found. No Linux tool availability was established;
WSL was not reconfigured, installed or globally shut down. Existing VM/Office stacks are explicitly excluded.
No infrastructure was borrowed from them and no new VM was created.

## Mandate and preservation

The user explicitly approved a dedicated external MCP adapter container as a narrow
exception to the shared Plugin & Skills rule. Existing connectors remain unchanged.
Only this worktree is edited. The original checkout stays on main with its 136 tracked
graphic changes and 277 untracked delivery/backup files. No real agents, LLM calls,
Second Brain, user documents, credentials, personal client profiles or real VM were used.
Selective commits are authorized; merge, tag, RC, publication and deployment are not.

## Architecture and trust

External client -> trusted TLS reverse proxy (future isolated acceptance test) ->
dedicated unprivileged HTTP MCP adapter -> private Unix socket -> Office application
services -> separate operational SQLite / configured Forgejo. The adapter has no database,
provider credentials, Docker socket or Plugin & Skills mounts. It forwards the requester's
credential; the backend independently authenticates it. No shell, merge, agent delegation,
administration or transitive Canva/Drive tools are exposed.

The SDK adapter is a separate package (SDK 1.32.2, Zod 4.6.7, locked dependencies).
Each HTTP request has its own SDK server/transport; no session-scoped principal is reused.
Supported MCP revisions are explicitly 2025-11-25, 2025-06-18 and 2025-03-26. Unsupported
initialization fails, rather than silently selecting a permissive older contract.
Application version/commit, API contract `1`, operational schema `1` and policy revision
are separate. Runtime application metadata uses the existing release/source version reader.

Machine grants contain SHA-256 token digests, subject, expected instance, offices,
actions, expiry and explicitly assigned requests. Tokens are random 256-bit values;
provisioning is explicit and outside images. There is no browser-session/admin fallback
and no OAuth authorization-server claim. Grant files are reloaded at every call and after
awaited reads; invalid/missing authorization fails closed. An ID header alone is not trust:
the client's TLS peer and the bearer credential must also be verified.

Production starts the backend socket only with explicit `AGENT_OFFICE_REQUESTS_CONFIG`.
The only accepted runtime mode is `read-only`. No configuration boolean enables writes.
Absent configuration starts nothing. Invalid opt-in configuration disables this component
with a generic diagnostic, leaving ordinary Office startup available.

## Contract and policy

External tools: `office_identity`, `office_offices`, `office_policy`, `office_status`,
`office_delivery`. Only authorized offices/objects are visible. A subject sees its own
requests or explicit assignments; office membership alone grants no access to colleagues'
requests. Discovery grants no read/write authority. Inputs reject unknown fields.

The synthetic policy is installed only by fixture/provisioning code, never seeded on update.
It requires the configured chief at intake, analysis/editing attestations on the exact artifact,
closing a rejected PR and reworking the same issue, then verified publication. Text is guidance;
finite structured guards govern transitions. Semantic content quality requires authorized
attestation. Matching a hash does not prove textual/structural coherence.

An Office receipt is not acceptance by the chief. The business reference is the Forgejo issue.
Status separates observed tracker facts/timestamp/freshness, technical execution and
attestation/uncertainty. A closed issue without delivery evidence is an anomaly; reads do not
reopen it or repair the ledger. Existing queue/peer JSON is not migrated or certified.

Operational identities: immutable request ID, tracker server/repository/issue IDs, content
revision, optimistic sequence, attempt and external effect ID. Clarification appends context;
it does not silently change agreed success criteria. Native requests and other providers are
unsupported. Policy changes require explicit adoption; old approvals cannot carry over.

## Limits and failure semantics

| Parameter | Value / reason |
|---|---|
| Inbound/outbound command | 64 KiB, bounded parsing and disclosure |
| Office pagination | 50, cursor is last authorized ID |
| Per requester | 60 calls/minute, no anonymous rate-map growth |
| Concurrent adapter/backend calls | 4 active adapter requests / backend principal calls |
| Network/request timeout | 10 seconds, no indefinite delegation wait |
| Provider response | 1 MiB maximum; redirects forbidden |
| Text / title / success criteria | 16,000 / 200 / 20 entries of 500 characters |
| Machine token default TTL | 24 hours; renewal is explicit |
| Idempotency | 30-day replay window; expired keys fail, never silently reuse |
| Command retention | Tombstones retained; 100,000-command capacity fails closed |
| Revocation | No positive cache; next operation/checkpoint rejects immediately |

In-flight irreversible provider effects are not undone by token revocation. Every new effect
requires another authorization checkpoint. Live revocation timing under Linux/load is pending.

The operational store uses existing better-sqlite3, WAL, FULL synchronous mode, foreign keys,
short immediate transactions and a five-second busy timeout. Receipt/idempotency key/outbox
intention are atomic. Payload conflict returns an error. Future schema versions and different
instance identities are rejected. SQLite backup is tested; no destructive automatic restore is
provided. Restoring an old ledger cannot establish current provider ownership or erase later
effects: it requires reconciliation before any write.

Registration uses a stable marker and reconciles a lost response before another POST. Once
an effect was started, an absent/ambiguous remote result suspends processing. PR effects reserve
the request sequence before the call; conflicting concurrent actions cannot both succeed.
Only issue-registration reconciliation is implemented automatically. Uncertain PR effects remain
suspended; there is no blind resume, universal exactly-once claim or automatic takeover.

## Inventory and gate matrix

| Requirement / path | Code and test evidence | Status |
|---|---|---|
| External MCP isolation and read contract | adapter + real SDK HTTP/private socket harness | Verified on Windows process harness; container/TLS pending |
| Object/action authorization, revocation, redaction, limits | authority/service + security/MCP tests | Synthetic PASS; live load/CA trust pending |
| Receipt, optimistic revisions, idempotency, SQL save failure | store + operational tests | Local SQLite PASS |
| Lost issue response, concurrent registration, ambiguous outcome | workflow + tracker double | Deterministic double PASS; real Forgejo pending |
| Chief intake, artifact-bound attestations, rejection/rework/publication | workflow + ten-actor deterministic cycle | Contract double PASS; not real Office agents |
| GUI, WS queue, internal MCP, jobs and repository handler | existing queue/worker/repository paths inventoried | NOT QUALIFIED for managed writes |
| Direct agent Git/API and protected branches | existing role/SHA protections are insufficient for process gates | BLOCKED: provider fencing/permissions integration required |
| Exclusive owner, clone and transfer | generation-change negative test with double; default provider refuses unverified owner | BLOCKED: no real exclusivity mechanism qualified |
| Image, release manifest and opt-in launcher | packaging/helper and synthetic archive tests | Source prepared; Docker/install/update test NOT RUN |
| Codex client | documented HTTP/bearer/header configuration, SDK harness | Actual Codex desktop/CLI NOT RUN |
| Semantic document quality | evidence references are handled as attestations | Requires authorized review; no LLM qualification |

The default closed gate set is compiled into runtime construction. The all-open fixture set
exists only in tests and must never be treated as a production readiness certificate.
All mutable external operations remain unadvertised; private backend also rejects them.
The provider refuses writes without a separately supplied verified owner check. This is a safe
boundary, not an implemented real-provider fencing protocol. To continue phases 5-7, an
authorized isolated Forgejo/Linux/Docker environment is needed and the owner/guard integration
must be implemented and qualified. No real stack is an implicit substitute.

## Milestones and acceptance

1. Baseline/typed contract/policy and ingress inventory: implemented; detailed matrix above.
2. Machine identity/isolated adapter/limits: implemented and locally exercised; deployment trust pending.
3. Read tools: SDK harness implemented and verified; no actual Codex profile changed.
4. Operational registry/recovery: core implemented; crash/restart/provider failure tests are synthetic.
5. Ownership/intake: intake contract implemented; exclusive real-provider ownership BLOCKED.
6. Full vertical/shared guards: deterministic core cycle implemented; GUI/internal/provider paths BLOCKED.
7. Mutable capability: disabled, mandatory upstream gates unmet. No mutable MVP compliance claim.
8. Distribution: image recipe, optional manifest loading, explicit launcher and package boundaries prepared;
   real image build, clean install, upgrade and rollback NOT RUN without Docker/Linux.
9. Integration: guide below; skill/plugin packaging and instruction retirement deferred until stable contract.
10. Handoff: this record distinguishes code, fixture proof and deployment acceptance; full mandate incomplete.

## Reproducible checks and current results

Local runtime provides Node and existing native SQLite. Root npm command and Docker are absent;
the bundled pnpm 11.25.0 installs only the adapter's separately locked development dependencies.

- `node --import tsx --test tests/office-request*.test.ts tests/office-requests.test.ts`: 35 PASS,
  including actual child-process SIGKILL before/after SQLite commit and private runtime opt-in/revocation.
- `python -B deploy/debian/test-request-adapter.py`: 6 PASS, including two/three-image archives and private-state rejection.
- Server/client TypeScript checks: PASS at the current development checkpoint.
- General suite attempted: FAIL/incomplete, stopped after stalled clone/ACP tests. It is not a green
  regression certificate. Environment cause is not presumed from an incomplete run.
- Relevant existing regression subset (auth, peer replies, workers MCP, queue, Forgejo bindings,
  configuration registry, native HTTPS startup and size): 112 PASS, 3 SKIP, 0 FAIL.
  Skips concern Windows symlink privilege/POSIX permission checks; they are not counted as passes.
- Server build, Vite client build and precompression: PASS. No client source changes.
- Adapter production-dependency audit: 92 dependencies, zero reported vulnerabilities at this checkpoint.
- Existing Linux release tests: NOT RUN, import blocked by missing Windows `fcntl` module;
  the registered WSL distribution did not complete the read-only tool probe.
  Python discovery with hyphenated filenames found zero tests and is not counted as verification.
- No live Forgejo, Docker, real-agent chain, real-machine update or RC was exercised.

During development the first new-test run failed in teardown (directory removal before database close);
the cleanup order was corrected. A concurrent-registration case then exposed competing recovery;
the operation now excludes a concurrent in-process registration and uses a durable effect claim.
Final new-test run is 35/35 PASS; initial failures are not counted as passes.

Cleanup of the 19 directories left by the initial teardown failure was rejected before execution
by automatic approval review (`blocked by policy`, no further reason supplied). It was not retried.
Read-only census: 19 synthetic fixture directories, 1,605,632 bytes; no personal credentials.
Subsequent successful runs clean their own new fixture directories. Exact retained paths are in the
ignored local evidence `AI/EXECUTION/retained-fixtures.json`. No claim of complete cleanup is made.

## Future client configuration (not applied)

After separately authorizing and verifying the TLS endpoint and provisioning a read-only requester,
Codex configuration can use the following shape. Values are placeholders, not installed credentials.

```toml
[mcp_servers.office_requests]
url = "https://office.example.invalid/mcp"
bearer_token_env_var = "AOP_REQUEST_TOKEN"
http_headers = { "X-AOP-Instance" = "PROVISIONED-INSTANCE-UUID", "X-AOP-Contract" = "1" }
enabled_tools = ["office_identity", "office_offices", "office_policy", "office_status", "office_delivery"]
```

Use the configured trusted CA; never disable TLS verification. The local process harness uses
loopback HTTP strictly as a test transport. Provisioning/configuration and actual Codex client testing
are still required. No proxy configuration or client profile is installed by this branch.

Primary references consulted: [MCP SDK](https://ts.sdk.modelcontextprotocol.io/server),
[MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization),
[Codex configuration](https://learn.chatgpt.com/docs/config-file/config-reference).
The static bearer mode is explicit provisioning, not an OAuth server implementation.

## Recovery and next authorized action

Without opt-in configuration there is no new listener, database migration or agent startup.
The launcher is explicit, publishes only loopback, uses a non-root identity with read-only rootfs,
and mounts only the backend socket directory. It does not create tokens, proxy routes or settings.
Release installation can load the optional image but never starts/enables the adapter automatically.

Stop only this optional component to withdraw the ingress. Keep its registry and provider evidence;
do not remove outstanding intents or copy an active identity into another installation. Any future
restore or ownership transfer must fence the old provider principal and reconcile remote effects.
Until those gates are implemented and proven, keep production read-only and do not publish a mutable
feature as compliant. No merge, push, tag, release, real deployment or instruction cleanup is implied.
