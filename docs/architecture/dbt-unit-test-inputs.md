# dbt unit test input comparison

`compareDbtUnitTestInputs` consumes two already decoded manifest snapshots. It retains unit tests whose `unique_id` is present in both snapshots, resolves each test's target model by its manifest ID, and compares that model's direct `depends_on.nodes` IDs. A newly added direct model or source dependency is a model-inferred finding when the retained test does not declare a matching input.

Fixture inputs are limited to declared `ref(...)` and `source(...)` identities in dictionary format. Resolution uses manifest unique IDs and package names where provided; names that resolve to zero or multiple records are uncertain. SQL formatted inputs, `this`, macros, and other input forms are unsupported because this helper does not parse SQL or execute dbt. Missing dependency arrays and unresolved dependency references also produce diagnostics and suppress a confirmed gap for that test. Indirect dependencies are not traversed.

Each snapshot is validated independently, including unique IDs, duplicate dependency references, and bounded record and edge counts. Results and diagnostics use stable ordering and `model_inferred` evidence: they describe the supplied manifest metadata and do not establish that dbt or any test ran. The helper is internal to the evidence package and does not make general model test-count claims.
