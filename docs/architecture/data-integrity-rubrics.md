# Data integrity review contracts

`data-guard-review-rubric@0.1.0` and `data-steward-review-rubric@0.1.0` are
bound in the model registry to the existing DataGuard and DataSteward core
templates and finding schemas. Their references match the corresponding
`schemas/specialists` manifests. The registry contract adds only each template's
agent-specific suffix after the shared stage prefix, so the system instruction
and shared PR context are not repeated.

DataGuard reviews SQL, migrations, schema definitions, constraints, transactions,
indexes and rollback concerns. It supports `unsafe-migration`,
`missing-constraint`, `query-defect` and `rollback-concern`; their potential
evidence ceilings are respectively `test_reproduced`, `test_reproduced`,
`runtime_verified` and `test_reproduced`. DataSteward reviews ingestion,
transformations, lineage, classification, retention and deletion. Its
`data-quality-defect`, `retention-gap` and `incomplete-deletion` types are capped
at `model_inferred`.

For provider requests, callers combine the shared finding shape with the
contract's declarative extension fields. After parsing, `parse(findings)` checks
each whole row with the existing strict core domain schema. This rejects unknown
fields, wrong agent or finding types, and evidence claims above `model_inferred`;
the schemas also reject verdict and decision fields. Recommendations remain
required for DataGuard findings, while DataSteward findings require `dataEvidence`.

The offline tests compile each wire schema with `checkProviderRequest`, verify the
manifest references and unchanged context prefix, and cover every supported
finding type including rollback concerns and incomplete deletion.

## Limits

This change binds contracts in the model registry but does not register shared
stage execution or activate providers. The integration with the provider gateway,
live provider conformance and owner-controlled runtime approval remain open.
