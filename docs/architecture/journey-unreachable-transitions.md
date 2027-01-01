# JourneyWise retained transition shadowing

`compareJourneyUnreachableTransitions` compares two caller-normalized inventories of ordered UI transition branches. A branch has a stable identity, exact source and target state IDs, an explicit event identity, a source location, and either an unconditional guard or an equality guard on one finite-valued field. The caller declares each field's finite domain and must assert complete inventory coverage and first-match semantics.

For a retained branch with unchanged source, event and target identities, the comparator checks whether it was selectable in the earlier inventory and whether every domain value that could select it is captured by an earlier branch in the later inventory. It reports `transition-shadowed` only in that case. Branch order is significant; event identities and state IDs are compared exactly, so distinct events and renamed states are not conflated.

Opaque predicates, incomplete inventories, missing or incomplete domains, or missing first-match semantics produce an `inconclusive` result without findings. The input is bounded to 10,000 branches and domain values per inventory. Invalid records and duplicate branch or domain identities are rejected. Findings preserve both caller supplied source locations and remain capped at `model_inferred`.

This comparison executes no UI, does not establish that caller-normalized records reflect an application, and makes no assertion about observed user behavior. Callers are responsible for binding inventories and source locations to revisions. It does not infer state reachability or product intent.
