# DataGuard review contract

The existing `data-guard@0.2.0` declaration already covers SQL, migrations,
schema definitions, constraints, transactions and indexes, and lists SQLFluff
and migration diffs as baseline sources and temporary database migrations, EXPLAIN
and pgTAP as enhanced CI sources. Its `data-guard-review-rubric@0.1.0` reference
is the identifier for this bounded offline contract.

Review SQL joins, null handling and data access for incorrect results; migration
ordering, locking, compatibility and data loss; schemas and constraints for
integrity invariants; transaction atomicity, isolation and concurrent writes;
indexes for correctness and access paths; and rollback for reversibility and data
recovery. Identify the affected code, failure conditions and impact, and recommend
an actionable change. Distinguish facts from assumptions and do not invent
execution results or infer that missing evidence is clean.

| Actionable output  | Finding type         | Maximum evidence level with matched CI evidence |
| ------------------ | -------------------- | ----------------------------------------------- |
| Unsafe migration   | `unsafe-migration`   | `test_reproduced`                               |
| Missing constraint | `missing-constraint` | `test_reproduced`                               |
| Query defect       | `query-defect`       | `runtime_verified`                              |
| Rollback concern   | `rollback-concern`   | `test_reproduced`                               |

These are conservative contract ceilings, not evidence assignments or claims that
any particular CI result proves a finding. Without CI evidence, DataGuard findings
reach at most `static_tool`, as the issue's parent specifies. The model validator
accepts only `model_inferred`; raising a level requires independently verified,
matching evidence and trusted normalization. A plain EXPLAIN plan test that
reproduces a finding reaches `test_reproduced`; an EXPLAIN runtime observation
can reach `runtime_verified` when it reproduces the finding on the same head and
the execution and finding association are independently verified. EXPLAIN output
alone does not establish a reproduced defect.

`buildDataGuardPrompt` uses the shared system message and unchanged PR
context before the DataGuard rubric. The caller must authorize and bind that
context to the run and head; the marker is not authentication. The template does
not configure a provider cache or prove a cache hit. The strict finding extension
requires the DataGuard identity, an open model-inferred finding, a known type and
a recommendation, and rejects unknown fields including verdicts and decisions.
Existing deterministic policy makes decisions from validated evidence, not model
verdicts. The prompt treats repository content as untrusted.

This contract is not yet wired to the manifest resolver or the shared specialist
stage, whose generic finding envelope does not validate this extension and requires
an output identifier different from the manifest's `specialist-finding`. The
runtime owner must integrate reference resolution and validate the extension at the
stage boundary, and demonstrate provider caching. Evidence collection, CI
integration and evaluation are separate tasks. No live model or CI review was run.
The original spec remains unavailable; this is an engineering interpretation.
