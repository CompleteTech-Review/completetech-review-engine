# Offline Terraform lint evidence

`projectTerraformLintEvidence` accepts SARIF bytes, trusted execution provenance,
and an explicit inventory of reviewed Terraform files with inclusive changed line
ranges. It delegates SARIF parsing and validation to `normalizeSarif`, which checks
the TFLint driver name and version against provenance supplied separately by the
trusted execution boundary. Provenance must declare Tier 0. A report claim alone
does not establish that TFLint ran.

The driver name and provenance use TFLint's lowercase `tflint` identifier. A
separate `tflint-errors` SARIF run is rejected: it reports execution diagnostics,
not lint findings, and projecting only the lint run could hide a failed or
incomplete analysis. Callers must handle those diagnostics before projecting
evidence.

Each normalized result is projected to its bounded rule ID, severity, repository
path, and line span. Free-form messages and other report fields are discarded.
Locations correlate only by exact repository-relative path. A location whose span
overlaps an explicit changed range is `changed`; a location in an inventoried file
outside its ranges is `unchanged`; a path absent from the inventory is
`uncorrelated`. Nested modules with identical basenames remain distinct. Different
rules at the same location remain separate observations. Results are sorted
deterministically and carry a `static_tool` evidence ceiling.

Inventory paths must be unique Terraform `.tf` or `.tf.json` paths. Paths and line
ranges are validated, and the normalizer enforces SARIF byte, depth, and result
limits. Malformed data throws a generic error. The function performs no I/O and
does not mutate inputs. It does not parse credentials, fetch plugins, initialize
Terraform, run a plan, infer infrastructure state, or prove snapshot binding.
Runtime owners must authenticate execution provenance and bind the report,
inventory, and changed ranges to the same reviewed snapshot. Sandbox activation,
manifests, and UI integration remain outside this helper.
