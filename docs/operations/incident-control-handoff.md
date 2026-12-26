# Incident-control handoff (draft)

[Issue #717](https://github.com/CompleteTech-Review/completetech-review-engine/issues/717)
asks for authorized single-action token revocation, model-connection disable and
spend stop, with an audit for every action. This handoff describes source and
remaining evidence; it does not establish that those controls are deployed,
available to a responder, or audited.

## Escalation and credentials

Use the confirmed incident process and designated responder when available;
[the first-review investigation guide](first-review-alert-runbook.md) says
ownership and rotation still need confirmation. The [GitHub App rotation and
compromise guidance](github-app-rotation.md#compromise-response) distinguishes
key/secret replacement from issued-token handling and calls for sanitized
incident evidence. Its dev-App rotation is planned, not executed. Local cache
cleanup does not revoke an issued credential or establish containment. Confirm
an authorized revocation process and its result with the responsible authority.

## Connection and spend boundaries

The [model registry contract](../architecture/model-registry.md#invocation-admission)
describes exact-version disable and rechecks before dispatch and per network
request through the adapter authorization hook. Its operator interface is a
trusted administrative source boundary, not proof of an available production
control or authenticated public interface. A later disable cannot cancel an
external call already dispatched; remote cancellation depends on the adapter.
Confirm the affected versions, deployment, authority, result and in-flight work
before claiming containment.

The [spend-cap contract](../architecture/spend-caps.md#headroom-observation-is-not-runtime-authorization)
describes reservation admission and a headroom snapshot, not a durable claim for
each paid effect. No worker paid-call dispatch currently consumes these helpers.
[#469](https://github.com/CompleteTech-Review/completetech-review-engine/issues/469)
remains open for integrated runtime enforcement and exhaustion propagation.
A cap or snapshot alone does not stop an already dispatched call or prove spend
has stopped. Confirm the applicable authorized response and independent outcome
with the operating owner.

## Offline evidence and acceptance gaps

The existing registry operator accepts `enable-connection` with an exact
connection ID, version and `enabled: false` in its JSON input. The offline
`packages/model-registry/test/runtime.test.ts` test exercises that command
against a synthetic store and confirms that a later registry invocation is
refused before credential resolution or adapter construction. It also checks
that a store failure is not reported as success. Existing store code locks the
selected state row for an update; this synthetic test does not verify database
permissions, transactions, concurrency or deployment. It does not cancel an
in-flight operation, disable other connection versions, or revoke a provider key.

Neither acceptance criterion is established for the complete set of actions.
The registry command relies on a trusted shell and database credential; it does
not authenticate an individual responder or write an action audit. The operating
owner must designate the authority and provision and verify the identity and
audit boundary before it can serve as an incident control. The credential issuer
and operating owner must provide and verify issued-token revocation. The spend
control implementer must integrate a durable stop with each paid-effect dispatch,
and the operating owner must establish its authorized, audited operational path.
The responsible systems must verify each action and its audit in deployment.

## Audit and evidence handoff

For each attempted action, give the authorized incident owner the affected scope
and exact version where applicable, UTC time, actor and authority as confirmed by
the responsible system, intended action, outcome or uncertainty, and a reference
to the corresponding authoritative audit record if one exists. Record unresolved
in-flight work and evidence gaps separately. Preserve only approved, bounded and
sanitized evidence; do not include credentials, payloads or review content. Follow
the [investigation guide](first-review-alert-runbook.md#triage-and-evidence) for
missing evidence and escalation. These requested fields do not assert that an audit
record, retention process, operator or approval exists. Do not claim any action was
audited, or the incident contained, until the responsible authority confirms it
with independent evidence. #717 remains open for actual control and audit proof.
