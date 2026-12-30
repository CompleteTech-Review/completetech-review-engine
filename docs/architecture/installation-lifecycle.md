# Authoritative installation reconciliation

This is a bounded implementation under #281. It reconciles an **existing,
administrator-provisioned** tenant/App/installation binding. It does not infer a
tenant from a webhook, claim a newly created installation, or complete onboarding.
The original source specification is unavailable; the decisions below are an
identified engineering replacement contract.

The `@ctr/installations` operator command and callable runtime obtain their target
from a separately checked database control login. The caller supplies a delivery
UUID and trusted mounted configuration, not tenant, organization, repository or
installation identifiers. The login is mapped by both PostgreSQL role OID and
role name to one existing binding. Its only application capability is executing
the narrowly scoped lifecycle read and apply functions; it cannot read or mutate
tenant tables directly. Ordinary tenant credentials cannot acquire this control
capability.

Acquisition uses the configured App's signed JWT against the fixed GitHub API
origin. It verifies the App identity, installation identity and owning account,
then obtains a fresh metadata-only installation token for bounded repository
enumeration. Two complete enumerations and a final installation read reject
observably changing or incomplete captures. This is a consistency check, not an
atomic GitHub/database snapshot. A verified App's installation 404 disables the
existing authority as deleted; transport, authorization, rate-limit, parse and
incomplete-enumeration failures cannot unsuspend or replace state.

The apply capability rechecks the administrator-owned grant and binding under
locks, validates every observation identity and repository before mutation, and
compares the revision. It updates this App's repository bindings, installation
suspension and an immutable canonical observation receipt in one transaction.
Removing access from one App does not archive a shared repository or delete
another App's binding. Deleted state cannot be reactivated by this capability.
Equal delivery replays return the existing receipt; conflicting observations and
stale new deliveries fail closed. A fresh acquisition is required after a revision
conflict. The checked client requires a confirmed PostgreSQL COMMIT response
before reporting an applied or replayed result.

The runtime stops before a later apply after cancellation or timeout. Cancellation
or connection loss during apply is an uncertain outcome: the command reports
unavailable, and the operator must reuse the same delivery UUID to reconcile the
receipt. It does not claim that cancellation can undo a commit that already won.
New review admissions and execution starts for verified captures recheck active
App/binding authority. Already-running remote work may continue after revocation.

## Supported operator caller

Build the package and its dependencies, then run:

```sh
pnpm --filter @ctr/installations... build
pnpm --filter @ctr/installations reconcile \
  --config /private/installation-control.json \
  --delivery 8c388c82-ad6e-4c87-8070-3f23e224ec50
```

Use a new delivery UUID for a new observation attempt and retain it across
uncertain retries. The configuration is a regular, caller-owned, absolute-path
JSON file with no group/other permissions and at most 16 KiB:

```json
{
  "app": "review",
  "clientId": "configured-github-app-client-id",
  "privateKeyPath": "/private/review-app.pem",
  "databaseUrl": "postgres://installation_control@localhost/ctr",
  "schema": "public"
}
```

The example contains no private key or password. Real files contain operator
credentials and must not be committed. The App private-key file is read through
the existing checked App signing implementation. Diagnostics and stdout contain
fixed error categories or the receipt status/revision/state, never the database
URL, App token, raw observation or GitHub response body. There is no configurable
GitHub origin or production HTTP transport override.

## Acceptance status for #281

This table records what the source on `main` supports. It is not a live result and
does not close the issue.

| Criterion                                | Met offline                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Still open                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each action is idempotent by delivery ID | Created, deleted, suspend and unsuspend observations commit once per delivery UUID. An equal replay returns the stored receipt. A different observation for the same delivery conflicts. Proven in `packages/db/test/installation-lifecycle.test.ts` and `packages/installations/test`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Automatic delivery from the webhook producer, durable retries and the authenticated bootstrap claim of an unknown `created` installation.                                                                                                                                                                                     |
| Suspended tenants run no reviews         | Ingress, snapshot admission, config and capture reads, and execution starts for verified captures require `suspended_at IS NULL`. Fresh legacy full-text mock executions check the repository's existing installation in the same tenant for `suspended_at IS NULL` under installation-before-repository lock ordering while preserving committed receipt replay semantics, the stricter verified capture checks, and developer reservation requirements (regression in `packages/db/test/legacy-mock-suspension.test.ts`). PostgreSQL checks installation authority when authorizing a workflow handoff attempt. First shared-context persistence checks installation authority before sealing the artifact. The worker checks capture authority before loading shared context. Direct reads of retained artifacts rely on the trusted caller to do so. Named PostgreSQL behaviour tests exercise these checks; they do not establish that every authority-reading path is covered. | An attempt authorized before suspension can still start a Temporal workflow after suspension commits. A first shared-context write that passes the authority check can commit after suspension. Cancelling reviews already running when suspension commits remains open. Live GitHub and deployment evidence is also missing. |

There is no automatic inventory of installation authority queries yet; building one is
a follow-up. Review new and changed authority-reading paths manually. The named
behaviour tests run in PostgreSQL suites on GitHub or an owned local cluster. The
configuration proof checks both inspection and binding with a suspended Review
installation and an active Planner installation in the same tenant.
The snapshot admission proofs cover suspension before the binding lookup and
suspension committed after the lookup hint but before the installation lock,
while the repository binding still exists.

## Provisioning and remaining acceptance

Migration 0034 introduces the administrator-owned control grant and receipt
contract. Provisioning a control login is a privileged deployment operation: the
role must be an unprivileged standalone login without inherited memberships,
schema/database CREATE, tenant table/column grants, or unrelated definer function
capabilities. The administrator grants only the two lifecycle function signatures
and inserts the exact role OID/name and existing binding mapping. A dropped and
recreated role does not inherit a previous OID's capability. Disable or remove the
grant and revoke EXECUTE to stop future reconciliations; an apply already holding
the grant lock has its documented transaction ordering.

Actual registered product App credentials and deployed control roles have not
been demonstrated. Source unit and owned protocol tests do not establish live
GitHub behavior, production provisioning or complete #281 acceptance. The owned
caller roundtrip exercises active, suspended, unsuspended and deleted observations
through loopback HTTP and a restricted PostgreSQL login, including exact receipt
replays, routing and repository binding changes, and rejected reactivation. It does
not invoke the webhook producer or prove cancellation of running reviews. The
restricted-role suite and caller roundtrip require separate recorded execution.
Authenticated bootstrap claim, account ownership verification, all lifecycle
webhook producers and active-run cancellation remain linked work.

Rollback disables the caller and revokes its function grants first. Preserve
durable state and immutable replay receipts; the down migration must refuse to
drop retained lifecycle work rather than silently discarding it.

Retained repository rows keep their numeric identity and references when GitHub
reuses a name. Reconciliation vacates an obsolete name to the reserved
`~ctr-retired/<repository UUID>` spelling, which cannot be a GitHub full name,
before assigning the current name. A name held by another organization or a
binding to another installation is refused for operator resolution. This does
not delete historical rows or reassign their numeric identities.

## Operator-triggered signed delivery

To reconcile a retained [installation delivery](https://docs.github.com/en/webhooks/webhook-events-and-payloads#installation)
for a provisioned binding, add `webhookSecretPath` to a separate private profile for
the same App. It must be an absolute path to the exact secret bytes, without an
extra newline. That profile accepts only signed deliveries. The original
profile without this field still supports `--delivery`.

```sh
ctr-installation-reconcile --config /private/signed.json \
  --webhook-body /private/body --webhook-headers /private/headers.json
```

Use private, caller-owned regular files in a trusted directory. Preserve the
raw body bytes and store exactly three strings in the headers JSON object,
with lowercase names `x-github-event`, `x-github-delivery` and
`x-hub-signature-256`. Use the original event name (`installation` or
`installation_repositories`), delivery UUID and signature. Reject duplicate fields when retaining the headers.
Keep these files out of logs and source control.

The [signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
covers the body. The delivery ID and event header are transport metadata.
The operator checks the App, installation and account IDs from the signed
body against its scoped binding. A `created`, `deleted`, `suspend` or
`unsuspend` action triggers a fresh GitHub read. The current authenticated
observation determines the committed state. A different observation for
an existing delivery ID conflicts with its immutable receipt.

For [repository scope changes](https://docs.github.com/en/webhooks/webhook-events-and-payloads#installation_repositories),
use the same profile. The operator accepts `added` and `removed` with the
original selection mode and both repository arrays. A selection change can
leave the removal array empty. The operator always fetches current membership,
even for an empty or stale delta. It replaces the bindings and records the
authenticated snapshot in the immutable delivery receipt in one transaction.
The receipt describes the observed scope at reconciliation time. It does
not reconstruct every intermediate change between deliveries.

Removing a binding prevents new access through that binding after commit.
The operator does not guarantee immediate delivery or cancel work that
already started. Those requirements remain open under #282.

This command requires a provisioned control binding and a trusted operator.
Automatic delivery, bootstrap provisioning and durable retries remain under #281.

## Repository identity deliveries (#283)

The same operator profile accepts a signed `repository` delivery with action
`renamed`, `transferred`, or `deleted`, an installation ID and a repository ID.
The signed body triggers a fresh capture for the scoped installation; it does
not authorize changes using the event's repository name, owner or action. The
installation ID must match the provisioned control binding. Capture checks the
configured App and account, and apply checks the revision and binding again.
The event header and delivery ID are not covered by GitHub's body signature.

On an authoritative capture, existing reconciliation updates selected repository
names by numeric ID and removes this installation's bindings for repositories
no longer in its scope. Historical repository rows remain. This behavior was
already present before this change. Each affected installation must be
reconciled separately, including any other App binding in the old tenant.
A transferred repository remains accessible through an old binding until that
binding is reconciled; work already started is not cancelled. A new tenant needs
its own provisioned binding and successful capture. A missing installation in a
delivery cannot be routed by this operator command.

This is not complete identity lifecycle coverage: `installation_target` rename
deliveries are not handled and the stored organization login is not refreshed.
Automatic routing, retries, and timely processing are not implemented. Live
GitHub subscription and delivery behavior and deployment provisioning remain
unverified. Operators must reconcile affected installations; engineering must
implement the missing account identity and delivery paths before claiming the
issue's acceptance criteria in full.

## Repository scope acceptance evidence

The existing signed operator accepts additions and removals and records the
authenticated membership observation with the binding update. The receipt is
an audit of that observation, not a complete history of GitHub changes. The
scope trigger unit tests cover stale deltas, a nonempty current membership,
rejected identities and acquisition failure. The restricted PostgreSQL operator
roundtrip covers binding changes, receipt history, replay and delivery conflicts;
it requires its external test services.

Neither #282 criterion is fully established. Immediate prevention requires a
deployed automatic delivery path, enforcement across review admission and
publication, and handling of work already in flight. Complete auditing requires
delivery and retry guarantees and evidence for changes between observations.
The service owners must implement and verify those paths, including live GitHub
and deployment behavior; an operator-triggered snapshot cannot prove them.
