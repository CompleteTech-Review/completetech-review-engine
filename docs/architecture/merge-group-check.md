# Merge-group aggregate checks

`createMergeGroupCheckReporter` in `@ctr/review` copies a completed PR aggregate check's conclusion and output to the `checks_requested` merge-group head through the existing check lifecycle. It makes no model calls. The caller supplies the verified delivery and a trusted association between that exact merge-group head and a completed PR result, including full Git tree IDs for the PR head and group head. Reuse requires equal full trees, matching installation and repository IDs, matching group head and a completed check on the PR head. It also requires matching base commit IDs, effective policy digests and review-input digests. A difference, missing evidence or invalid input is rejected before any writer call. Full-tree and base-commit equality are conservative: even unrelated changes prevent reuse.

The caller must authenticate the delivery and current installation/repository binding, establish the PR membership and the provenance and currency of both tree IDs and the completed result, and bind the writer to that same authorized repository. The reviewed inputs must come from the snapshot and effective policy recorded with that exact completed run; the group inputs must be independently established for the current group and its trusted base. Compute the 64-character lowercase SHA-256 digests using the same unambiguous canonical encoding on both sides. The effective policy digest must cover the entire resolved policy, including inherited and mandatory requirements. The review-input digest must cover every other input affecting review, including the captured diff, context, routing metadata, and pinned workflow, specialist and model revisions. Omit only the head commit identity from that digest when the independently verified full head trees match. If any input or equivalence cannot be established, do not call the reporter. Matching digests and input shapes do not establish provenance or completeness; this component does not compute or verify them. The caller must also hold a durable exclusive lease for the group, record write intent, reconcile uncertain GitHub writes and recheck the current group before any retry. The reporter prevents repeated attempts within one instance, including after a failure, but this is not durable coordination. A failed publication may have succeeded remotely; never blindly retry. The dashboard URL refers to the original PR run. No model or re-review interface is present.

## Reporter lifetime

Each reporter accepts 10,000 distinct installation, repository and group head combinations. After validating reuse eligibility, it rejects an already-aborted signal before reserving the group or a capacity slot. That known cancellation makes no writer call and leaves the group eligible for a later delivery. Once reserved, the duplicate guard remains in force even when cancellation or another failure occurs: queue, start or completion may have reached a writer, so the outcome is uncertain and requires reconciliation. Invalid inputs and duplicate attempts consume no extra slots. A full reporter rejects new groups before writing.

For each authorized repository, keep a current reporter. After acquiring the group's durable lease, reconciling prior writes and recording intent, check capacity and dispatch without an intervening await.

```ts
if (report.isFull()) {
  report = createMergeGroupCheckReporter(writer, dashboardOrigin);
}
return await report(delivery, source, signal);
```

Keep the lease through publication and recording the outcome. Let calls on the retired instance finish under their own leases. The replacement has no memory of earlier attempts. Keep the same durable records across rotations and restarts. If a write was uncertain, block that group until reconciliation establishes whether GitHub accepted it. Never rotate to retry a failed call. Other cleared groups can proceed on the replacement.

## Integration limits

Offline tests use a synthetic writer. Webhook dispatch, trustworthy PR association and tree retrieval, persisted result lookup, canonical input capture and verification, durable idempotency, restart recovery and live GitHub verification are not wired. An absent, ambiguous, stale, changed-tree or unverified-input result cannot currently produce a check with this component, so the overall merge-queue criterion is not yet established. Scoped re-review execution for changed dependencies is not wired.

## Offline dependency decision

`planMergeGroupReview` compares a complete PR-head-to-group-head change list with the exact paths on which each completed review agent depended, including both sides of renames. It selects all intersecting agents for scoped work, or returns a reuse candidate if none intersect. A change to other review context requires a full review. Invalid input rejects without a decision. This is an offline plan, not execution or authorization to publish.

The trusted caller must authenticate the delivery, repository, PR membership and completed result; pin both heads; and supply a complete comparison and complete dependency paths for every agent and every review-affecting code dependency, including absence and directory or global dependencies represented by all relevant paths. If that coverage cannot be established, neither scoped work nor reuse is safe. The two context digests must use the same canonical encoding and cover all remaining review-affecting inputs, including effective policy, base, routing and pinned model and workflow versions; they must be independently established and bound to the reviewed run and current group. Equal digests alone cannot establish their provenance or completeness. Changes that can introduce new dependencies or alter routing must be represented in that context or cause a full review. Revalidate the group and authorization before execution and publication. A scoped result must combine the newly completed required work with still-valid prior work and findings under the current policy; failure, cancellation or uncertainty must never become a passing check.

The existing reporter still requires equal full trees and inputs; this planner does not relax that boundary. Runtime integration must gather and verify evidence, execute scoped reviews, reconcile findings, and safely publish the combined result or establish a safe changed-tree reuse path. Until then, unrelated changed trees are reuse candidates only, and the queue can still lack a check.

## Offline coordinator

`createMergeGroupReuseCoordinator` joins the trusted comparison, verified delivery and completed source result. It cross-checks the compared PR and group heads and trees against the source and delivery association. A scoped plan returns the affected agent IDs, and a full plan asks the caller for a complete review; neither invokes the check writer. A reuse plan is publishable only when the PR and group trees, base, effective policy and review-input digests all match. If tree or input equivalence is insufficient, it returns `unresolved` without writing or asserting publication.

The coordinator retains one reporter for its lifetime. A successful publication returns `published`; reporter preflight rejection returns `rejected`; a writer-phase failure returns `write_uncertain`. An uncertain result must never be resubmitted through that coordinator. The caller still owns authentication, durable lease and intent, reconciliation, and current-group verification. This remains an offline coordination seam, not webhook or live queue integration.
