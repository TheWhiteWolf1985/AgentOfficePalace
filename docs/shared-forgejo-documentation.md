# Shared Forgejo organization

The optional controlled mode still binds exactly one private office repository
and verifies the controller, owner team, collaborators, branch protections and
provider fence. The legacy dedicated-owner mode still requires exactly one
visible repository. On Forgejo 17, a repository-scoped PAT cannot read all
administrative metadata. Do not copy a broader organization token into Office.

For a shared organization, run `distribution/forgejo-audit/server.py` as a
dedicated Linux UID, on a private Unix socket. Configure version 1, the exact
HTTPS `server`, `repository`, numeric `repositoryId` and `ownersTeamId`, plus
`tokenFile` and `caFile`. Its upstream principal is the configured non-site-admin
owner with read-only scopes for user, organization and repository metadata.
Only the broker can read that token. The app config uses
`auditSocket: {"path": "/run/.../forgejo.sock", "uid": 123}` **instead of**
`auditTokenFile` and retains `organizationAudit` and the existing branch gates.

Use a root-controlled runtime parent, a broker-owned 0750 directory and a
0660 socket whose group is the Office service group. The broker binds no
network listener, accepts only fixed GET operations, pins the repository ID,
strips metadata not used by the guard and refuses issue, content, other repo,
other team, redirect and write requests. Do not mount the broker directory or
owner credentials into worker or requester containers.

The controlled documentation policy can map one phase label per state and a
separate blocked label. Configure existing repository labels under
`issueLabels` (`prefix`, `intake`, `writing`, `analysis`, `editing`, `approval`,
`publication`, `blocked`). This is an idempotent projection of the ledger, not
an alternate way to authorize work. The final PR references the issue and
review proof at its exact commit; rejection records the reason on that issue.
An exact revision, attempt, PR and commit notification wakes an idle chief
for review. Recovery backfills the missing notification for an open,
unapproved PR without modifying the PR. Approval and merge still require
the configured chief; a stale notification does not reopen anything.
After a rejection, a separate handoff returns the existing issue to writing.
The controlled request read can show the prior Markdown draft for reference;
it never exposes the registry or reuses approvals. For the new exact
candidate, `read.documentValidation` reports the pinned validator digest,
commit, base, timestamp, baseline and new-finding counts. A successful
recorded result is reused by `check-proposal`; the chief need not rerun
the slow comparison just to inspect the evidence.

For installations using the wiki checkers, declare
`documentation.validation: {"id": "...", "digest": "..."}`. The private
application config names the two root-controlled files in
`documentValidation: {"program": "...", "pins": "..."}`. The digest is
SHA-256 of the UTF-8 string `sha256(program):sha256(pins)` (lowercase hex).
The helper validates only immutable local Git snapshots, never the deployed
checkout. It distinguishes existing findings from new ones, requires the
pinned tools and their original baselines, and fails closed on new findings.
Keep transcripts and pin files outside Git when they contain deployment data.

An installation that uses the wiki source registry can explicitly opt in with
`documentation.sourceRegistry: {"format":"wiki-source-pages-v1","path":"99_Controllo/evidenze/fonti.json"}`.
Enable the identical `sourceRegistry` setting at the target receiver. Agents
can submit only Markdown changes. The pinned validator can derive an update to
one existing registry, from the document's declared sources, without exposing
the registry to the agent. Only the derived backlinks are permitted. They count
toward the total bytes limit but do not consume an additional Markdown slot.
The SHA-bound reviews, publisher receipt and file hashes cover the registry.
The receiver independently rejects changes to unrelated source fields or pages.
For a narrow pilot, set identical `sourceIds` arrays in both registry
settings. Derivation and publication then reject backlink changes outside
that list; it does not grant agents the ability to read those sources.

### Registry staging and recovery

The registry derives backlinks from Markdown frontmatter. A restricted optional
intake source is a separate observation. It neither grants backlink permissions
nor forces a restricted file read. Text-mode line endings go to the parser only.
The proposed Git blobs, hashes and byte counts always refer to the original bytes.

A failed derivation before a Git intent marks the current request blocked.
Read `office_status` or the queue for the reason and recovery action. The chief
or an authorized writer must read the latest sequence and check revision, attempt
and base. Correct affected drafts with new keys if needed and retry the **entire**
`stage-changes` manifest. Keep unchanged uploads. Do not send a clarification
to poll status. A failed replacement blocks review of the prior candidate.
A successful stage clears the block and requires fresh attestations. Uncertain
Git effects still require their existing reconciliation procedure.

Only fixed codes cross the process boundary. Exit 20 identifies the Git store
or pin inventory, 21 the parser, 22 registry data, 23 document metadata,
24 and 25 references outside the accepted set, 26 a protected document type,
27 size and 28 a Git timeout. Office combines 24 and 25 for callers. It never
returns parser text, stderr, registry entries or source paths in the diagnostic.
The backend distinguishes runner setup, timeouts, excess output and invalid
results. A legacy helper exiting 1 maps to `DOCUMENT_REGISTRY_PROCESS`.
A previously unrecorded failure cannot be classified retroactively.

Keep the configured validator file and pins immutable. Deploying a new backend
alone preserves old pins and does not change policy. Detailed Python exit
categories require separate approval of the new helper digest under the normal
policy procedure. Never overwrite an active pinned program, recompute approved
hashes silently or transfer approvals to a new policy. Test with synthetic inputs
before rollout. The recovery wording for the same revision assumes an unchanged
policy, authority, base and scope.

### Policy adoption

A policy change never silently expands an accepted request. For a request
without an outstanding PR or merge, the requester must clarify its scope on
the same issue. The operator can bind that clarification in a private
`policyAdoptionsFile`: an array of records with `request`, `previous` and
`target` policy hashes, current `revision`, exact `clarification` and revised
`criteria`. The chief must adopt it through the ordinary revise operation,
which clears the previous approvals; the previous criteria remain in the
audit history. Do not use this mechanism to reopen a rejected PR.

On promotion from a pilot to an ordinary scope, `historicalPoliciesFile`
can bind older policies to the same office without enabling any operations.
The private list contains entries `{office,hash,policy}` from the exact prior
configuration. An old policy is used only to read a closed request with a
matching durable completion proof. A current tracker observation is still
required; reopening or a proof mismatch never appears completed.

Qualification requires real Forgejo with two repositories, the original
branch guards, issue label transitions, delayed merge observation, safe
resume, verified publisher receipt, and an isolated restore/rollback.
Existing finite inventory and requester token lifetime remain in force.
