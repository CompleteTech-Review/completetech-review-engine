# Workflow diagnostic permutations

`apps/api/test/workflow-diagnostic-permutations.test.ts` exercises the current
`POST /workflow-versions/validate` contract through Fastify injection and a local
policy reader. Its connected document contains two independent pinned model turns,
two publishers, a human gate that reaches only one publisher, and a finish node.
The tenant snapshot confirms the first model pin, omits the second turn's revision,
sets the first model's cost ceiling below its declared cost, and requires the human
gate. One request therefore reports `model_turn_unavailable`,
`node_cost_limit_exceeded`, and `required_gate_not_before_publisher` together.

The test submits the same connected graph in two node-array orders and resolves each
returned `nodes/<index>` path back to its node ID. The unavailable revision always
belongs to `model-b`, the exceeded ceiling to `model-a`, and the uncovered gate to
`publish-b`. It then corrects each fault separately and verifies that the other two
diagnostics remain. A graph with a missing dependency confirms the reader is skipped;
a throwing reader confirms the mandatory-gate and budget policy unavailable results.

These are diagnostic combinations only. Structural success does not make `valid` or
`complete` true and does not grant activation. The tests use the existing route,
schema, diagnostic codes and local reader contract; they add no policy defaults or
live registry/provider access.
