# SignalWatch promtool rule evidence

`projectPromtoolRuleEvidence` correlates caller-normalized rule-check observations
with an independently supplied inventory of changed rule files at one reviewed
head. The caller supplies the invocation outcome, verified promtool version and
available rule and location diagnostics. This module is pure: it does not execute
promtool, parse a report format, or discover changed files.

The head on the inventory and invocation must equal the requested head. Repository
paths must be safe, relative paths, and an invocation result must name an inventory
path. Paths are matched in full, so equal filenames in different directories stay
distinct. Identical duplicate file results collapse to one result; differing
results for one path are `conflict`. An executed file result with an empty
diagnostic list is a checked file with no errors. A file absent from output is
`missing-output`. Skipped and failed invocations are `not-run`. A complete result
requires a complete inventory and a nonconflicting output for every inventoried
file; otherwise coverage is incomplete. An executed invocation with no file output
has overall status `missing-output`.

Only checked files from an executed invocation carry a `static_tool` evidence
level. Missing, conflicting, skipped and failed observations remain
`model_inferred`; none means that the rules are valid. The level is an attribution
ceiling, not proof of execution. Trusted caller code must authorize and bind the
head, inventory and normalized observations, and verify the tool version.
Diagnostics and file counts are bounded, and malformed or unsafe inputs are
rejected with a generic error.

The tests use synthetic normalized values. They do not run promtool, assert an
external report encoding, validate alert delivery, or establish runtime ingestion.
