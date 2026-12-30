# SpecTrace requirement loss corpus

The version 1 fictional corpus in
[`requirement-loss-corpus-v1/corpus.json`](../../fixtures/evaluation/requirement-loss-corpus-v1/corpus.json)
evaluates `compareRequirementScenarioCoverage` on paired snapshots with explicit
authorized issue and Project requirement targets. It covers a remaining reference
after one scenario is removed, loss of the last reference, removal from the head
authorized inventory, and a moved scenario that keeps coverage. It also includes
conflicting target sources in either snapshot, incomplete previous and head
snapshots, and a scenario tag with no authorized target.

Expected observations are authored in the fixture independently of the evaluator
output. The Vitest harness requires the exact case ID set and matches each output
to one expected observation at most once. An observation matches only when target
kind, identifier, source, loss reason, every previous scenario location and
evidence level all match. Extra observations, duplicates, omitted observations
and changed labels therefore fail. A deliberate changed-reason-and-location
check confirms a wrong label scores one extra and one miss.

Only complete, unambiguous cases are scored. The fixture marks four cases
unavailable: two with conflicting authorized sources and two with an incomplete
snapshot. Those cases are counted and reported separately from observation
precision and recall. The current available observations score 2 true positives,
0 extras and 0 misses (precision 1.0, recall 1.0); four of nine cases are
unavailable. These are corpus results, not a per-agent quality floor or a CI
regression policy.

The exercise is offline and uses only fictional identifiers. Targets come solely
from each snapshot's explicit authorized inventory; scenario references cannot
authorize a target. The evaluation performs no network access and does not
establish that a requirement is implemented or that a scenario executed.
