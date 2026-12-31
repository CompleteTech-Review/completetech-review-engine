# Offline retry fallback taxonomy comparison

`diffRetryFallbackTaxonomy` compares complete caller-normalized snapshots for one
repository at distinct revisions. Each snapshot contains the policy records and
error classifications accepted by `validateRetryPolicies`, plus keyed exact rules
and keyed fallback rules. Exact rules take precedence even when the selected
policy excludes the error from its `retryOn` list. A fallback rule is considered
only when no exact rule for that error exists.

A terminal error is reported as newly retried only when its head classification,
selected rule, and selected policy have source coordinates, and the selected
policy lists that error in `retryOn` with a valid `maxAttempts` greater than one.
This treats the attempt limit as total attempts, including the initial attempt.
An exact exclusion therefore shields the error from a retrying fallback policy.
Changing a keyed fallback to a policy that allows another attempt can produce a
diagnostic; changing declarations' array order cannot.

Missing rules or defaults, duplicate keyed definitions, missing or conflicting
classifications, unknown classifications, and unavailable source attribution are
inconclusive. Existing terminal retry conditions are not repeated when the
effective behavior does not change. Diagnostics point to the selected rule, policy,
and classification in the head revision and use `static_tool` as their evidence
ceiling.

The caller must authenticate revisions, bind records and source coordinates to
those revisions, and establish inventory completeness. This helper does not parse
source files, infer library behavior, execute retries, or change worker policies.
It is not connected to a sandbox, package entry point, manifest, or UI.
