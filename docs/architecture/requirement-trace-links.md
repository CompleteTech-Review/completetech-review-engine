# SpecTrace requirement trace links

`correlateRequirementTraceLinks` correlates caller-normalized scenario references
with an authorized linked-target inventory. A reference is an exact, fully scoped
identifier and a target kind (`issue` or `project_requirement`). Repository scope
is part of an issue identifier, so equal issue numbers in different repositories
do not match. Exact repeated references within one scenario are deduplicated;
independent linked records for the same scoped identifier are returned as an
ambiguous match with only their kind, identifier and optional source label.

Every result retains the supplied source path, line and scenario name. A complete
inventory makes an unmatched reference `missing`; an incomplete inventory makes
it `unknown`. No result includes issue bodies or Project field contents. The
component bounds scenario, target and reference counts and does not fetch data,
parse raw Gherkin, call the planner or promote evidence. A resolved link records
only a correlation. It does not show that implementation exists, a test ran, or
an acceptance criterion passed.

The caller is responsible for authenticating the user or installation, checking
authorization to read each linked issue and Project field, and binding the
inventory and normalized scenarios to the intended repository snapshot. Inputs
are caller-normalized, so their provenance and correctness are not established
here. The `model_inferred` label describes the baseline trace association; it is
not an authorization claim or evidence of execution. Do not treat absent targets
as missing unless the caller can establish that the supplied inventory is
complete.
