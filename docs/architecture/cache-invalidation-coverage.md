# Cache invalidation coverage review

`packages/evidence/src/cache-invalidation-coverage.ts` compares caller-normalized
writer and invalidation declarations from a previous and a current snapshot. A
requirement identifies the environment, resource, mutation, and stable key family
that is in scope. Families absent from the supplied requirements, including
TTL-only families, do not produce observations.

Writers correlate on environment, resource, and mutation. A direct invalidation
covers its exact key family. A grouped invalidation covers families explicitly
listed by a group declaration in the same environment. Any matching direct or
group path is sufficient; unrelated environments and mutations do not count.
When a tracked mutation gains another writer, that writer receives its own
observation. A writer whose namespace changes is reported against its current
family. An unresolved dynamic family remains inconclusive.

Observations include sorted declaration locations and use `model_inferred`
evidence. `invalidation-regression` means a prior writer was covered and the
current matching writer has no declared matching path. `new-write-uncovered`
means the current writer was not present in the previous snapshot and has no
matching path. `uncovered` describes an existing path that has no matching
invalidation in either snapshot. `covered` reports at least one explicit current
path. These declarations do not establish runtime execution, invalidation
behavior, or freshness guarantees.

The Vitest suite uses synthetic normalized declarations only. Tool execution,
package exports, runtime wiring, and live cache behavior remain outside this
evidence seam.
