# Dense workflow budget stop evidence

`decideWorkflowBudgetStop` requires the stage snapshot and every completed stage's
findings to be dense arrays. Each index from zero through `length - 1` must be an
own array property. Holes and inherited numeric properties are rejected before
mapping, so no stage can disappear from completeness and no unchecked finding can
enter the result. Every present stage and finding is then validated by the existing
record and schema checks.

Dense completed findings remain in stage order and preserve their order within each
stage. Allowed gates continue pending required and optional stages as `waiting`; an
exhausted gate leaves required work `waiting`, marks optional work `stopped_budget`,
and retains completed evidence. The result still flows through the existing agent
decision and workflow finish path, where exhaustion cannot produce an approval.

This validation does not change cap policy, spend settlement, or production
admission. It validates only the caller-supplied snapshot and spend observation; it
does not establish atomic reservations, durable replay, or live service behavior.
