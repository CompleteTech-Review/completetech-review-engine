# Offline retry taxonomy alias drift

`diffRetryTaxonomyAliasDrift` compares explicit, caller-normalized aliases in two
complete snapshots for one repository at distinct revisions. Alias rows are scoped
by operation ID and original error identifier and point only to another symbolic
identifier. Classifications remain attached to canonical identifiers; no alias is
inferred from free text, and no provider or runtime policy is executed.

A drift is reported when the same operation and original identifier resolve through
their respective alias chains to a terminal base classification and a retryable head
classification, while the operation policy is unchanged. The head canonical target
must appear in that policy's actual `retryOn` list, and `maxAttempts` must exceed
one. The diagnostic preserves the head mapping source and base terminal
classification source. A renamed alias with unchanged terminal resolution does not
produce a drift. Operation IDs keep otherwise identical aliases in independent
scopes separate.

Alias traversal is deterministic, follows at most 64 edges, and requires exactly
one target at every step. Cycles, unresolved targets, conflicting alias definitions,
missing classification evidence, and conflicting or unknown canonical
classifications are inconclusive when a changed head mapping provides source
evidence. Inputs are bounded to 1,000 policies, classifications, and alias rows
per revision; identifiers and source coordinates use the retry-policy validator's
existing bounds. The caller must authenticate revision identity, completeness,
and source binding. `static_tool` describes the ceiling for this offline analysis,
not proof of execution or live retry behavior.

This helper does not extract aliases or policies, establish source authenticity,
or make a review decision. Sandbox and normalizer integration, live behavior, and
owner review of the interpretation remain open.
