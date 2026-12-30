# ShipReady required check corpus

This offline corpus drives synthetic base branch rules and head check inventories through `assessRequiredChecksWithHeadRevalidation`. It begins with reader results, then asserts both the aggregate readiness and every requirement's status by full requirement identity (context, integration, ruleset ID and ruleset source). This keeps repeated contexts from hiding a missing or misclassified ruleset requirement.

The cases cover two integrations publishing the same context, a wildcard integration requirement, repeated requirements from multiple rulesets, pending and contradictory runs, a missing requirement beside an unrelated successful run, a base branch change during collection, and incomplete rules or check reads. Reader order permutations are replayed and compared by requirement identity. Any incomplete read or changed binding remains `unknown`.

`ready`, `blocked`, `pending` and `unknown` describe required-check readiness for the observed binding. They are inputs to review processing, not the final review conclusion: the final conclusion also applies the review's evidence, policy and decision rules. A ready check assessment does not approve a review or authorize a merge, and this corpus does not change GitHub calls or decision policy. It uses synthetic readers and establishes no live API behavior or authorization.
