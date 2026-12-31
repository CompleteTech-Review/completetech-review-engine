# Multi-gate publisher coverage oracle

[multi-gate-publisher-oracle.test.ts](../../apps/api/test/multi-gate-publisher-oracle.test.ts)
exercises `POST /workflow-versions/validate` through Fastify injection with
multiple required gate types (`budget`, `human`, and `consensus`) and multiple
instances of the same gate type. It complements
[workflow-gate-dependencies.md](workflow-gate-dependencies.md), whose suite
focuses on a single `budget` gate.

## Oracle method

The endpoint walks `dependsOn` backwards from each `publisher` node to collect
its strict ancestors. The test computes expected coverage independently by
running Kahn's topological sort and propagating reached gate types forward from
`trigger` to each descendant. A node's own type is excluded from its strict
ancestor set so downstream gates are never credited to earlier publishers.

For every policy snapshot, the test compares the endpoint response against the
oracle for:

- `required_gate_missing` on `['nodes']` when a required gate type is absent
  globally from the document, without emitting
  `required_gate_not_before_publisher` for that type.
- `required_gate_not_before_publisher` on `['nodes', String(index), 'dependsOn']`
  for every publisher missing at least one present required gate type in its
  strict ancestor set.

## Cases covered

- **Bounded fork-and-join matrix**: 18 valid acyclic graphs spanning `budget`
  (`before-fork`, `left-only`, `absent`), `human` (`before-fork`, `right-only`,
  `absent`), and `consensus` (`covers-join`, `late-sibling`), each validated in
  original, reversed, and interleaved node orders with reversed `dependsOn`
  lists.
- **Duplicate gate instances**: multiple `budget`, `human`, and `consensus`
  nodes covering different subsets of publishers so each publisher's exact
  missing types and document-index paths are checked.
- **Late joins and downstream gates**: sibling branches that join only at
  `finish`, and `budget`/`human` gates placed downstream of a publisher on the
  path to `finish`.
- **Global absence and synthetic readers**: distinct synthetic authorized
  `workflowPolicyReader` instances across tenants and `requiredGateTypes`
  subsets/orderings, plus a `403` check confirming unauthorized requests do not
  invoke the reader.

The test preserves the existing ancestor rule, policy snapshot format, and
response contract (`valid: false`, `graphValid: true`, `complete: false`, and
the existing unavailable diagnostics). It does not certify activation or replace
admission checks.
