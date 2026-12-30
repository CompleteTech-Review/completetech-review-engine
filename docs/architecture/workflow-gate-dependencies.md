# Workflow gate dependencies

`POST /workflow-versions/validate` uses the trusted tenant policy snapshot to
report when a required gate node exists but does not constrain a publisher. For
each publisher in a structurally valid document, it follows `dependsOn`
transitively and requires at least one node of each present required gate type
(`budget`, `consensus`, or `human`) in that publisher's ancestor set. A gate on a
sibling branch that only meets the publisher at `finish` does not constrain that
publisher. The diagnostic names the required type and affected publisher.

The existing `required_gate_missing` diagnostic remains for policy-required types
that are absent. This check does not infer policy, run a workflow, or certify
activation. An unavailable or invalid policy snapshot leaves mandatory gate
validation unavailable. The endpoint continues to return `valid: false` and
`complete: false`; callers must perform separate current admission checks before
persistence, activation, execution, or publication.
