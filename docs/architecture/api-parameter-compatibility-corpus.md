# APIShield retained parameter compatibility corpus

Issue #512 adds a small offline corpus in
`packages/evidence/test/api-parameter-compatibility-corpus.test.ts`. It runs the
existing OpenAPI parameter serialization and primitive type comparators against
synthetic before/after revision pairs and compares their diagnostics with
independent exact labels. The seeded case has a path-level inherited query
parameter changed from the implicit `form` default to `spaceDelimited`; an
operation override remains effectively `form` because its explicit setting is
equivalent to the implicit default. A second inherited parameter changes from
`integer` to `string`, while a `get` override shields that operation. The
expected findings therefore identify the `post` operation, query location,
parameter name and diagnostic contents independently for each comparator.

The corrected-head and clean-head cases have no retained effective change. An
unsupported `$ref` case is kept separate and must produce `inconclusive`, so it
cannot count as a clean pass. Exact one-to-one matching consumes each expected
label once: a duplicated diagnostic is an extra, and a diagnostic with the
wrong parameter identity is both an extra and a missed label. Scores are
reported as raw precision and recall behavior by those assertions; this corpus
does not set an evaluation target or floor.

The comparators intentionally reject retained parameter shapes beyond their
individual supported subsets. To exercise both with these revisions, the test
uses comparator-specific OpenAPI projections: the serialization view contains
the array parameter and the type view contains the primitive parameter, while
keeping the same paths, methods, inherited/overridden relationship and change
scenario. It does not claim either comparator can analyze a mixed document
containing both parameter shapes. Fixtures are synthetic and local to the
suite; there is no external corpus access or modification.

This verifies only the two offline comparator outputs and local label matching.
It does not run APIShield, GitHub, Spectral, OpenAPI diff, live CI, or the
external evaluation harness, and it does not establish an agent quality floor.
Integration with the external corpus and any owner-approved quality target
remain open.
