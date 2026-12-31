# Journey submit outcome coverage

`compareJourneySubmitOutcomeCoverage` compares caller-normalized submission action
declarations and UI response transitions in memory. A submission is matched by its
exact `(flowId, stateId, action)` identity. Outcome names are deduplicated and
sorted, so repeated declarations and input ordering do not affect results.

For each retained action, the comparator checks every outcome declared after the
change against a response transition for that same flow, state, action and
outcome. A response explicitly marked as a catch all (`outcome: '*'` and
`catchAll: true`) covers every declared outcome. An outcome newly present after
the change without a handler produces `unhandled-outcome`. When an outcome was
declared and handled before and remains declared but has no handler after, the
comparator reports `removed-handler`. Outcomes removed from the declaration are
not evaluated, and unrelated actions do not supply coverage.

Inventories declare whether their observations are complete. An incomplete
inventory, response referring to an unknown action, or unknown dynamic outcome or
response condition yields one `inconclusive` diagnostic and no partial findings.
Findings include the action source for uncovered outcomes or the previous
response source for a removed handler when available. Every conclusion is
bounded to `model_inferred`.

Inputs are bounded to 5,000 actions, 20,000 responses and 64 outcomes per action;
labels are limited to 128 characters and source paths to 512 characters. The
helper does not execute UI code, establish runtime reachability, or claim that an
end-to-end journey ran. The caller remains responsible for complete normalized
observations and revision attribution.
