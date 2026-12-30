# SpecTrace scenario link retargeting

`compareScenarioRequirementLinks` compares caller-normalized scenario records
across two snapshots. The caller supplies each scenario's stable identity so a
retained scenario can still be matched after its file or line moves. Each
snapshot supplies its authorized issue and project requirement targets and
whether that inventory is complete. Link resolution uses the existing
`correlateRequirementTraceLinks` contract: references match exact target kind,
scoped identifier and authorized source, and repeated references are
normalized to one association.

For a retained identity, added and removed associations are reported separately
with the old and new deterministic locations. This detects a scenario retarget
when the same requirements remain covered by other scenarios. Ambiguous targets,
unresolved references and incomplete inventories produce an unknown result for
that scenario rather than a definitive change. New and deleted scenario
identities are outside this retained-scenario comparison. Results are sorted by
stable identity and association identity.

The caller must authenticate and authorize targets, normalize references, bind
both snapshots to their intended revisions, and supply stable identities. This
helper does not fetch GitHub Issues or Projects data, parse feature files, decide
whether a requirement is satisfied, or establish that a scenario ran. Changes
carry only `model_inferred` evidence describing the supplied link comparison.
