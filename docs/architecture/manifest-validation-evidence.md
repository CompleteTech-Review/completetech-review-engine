# Offline manifest validation evidence

`projectManifestValidation` projects caller-normalized kubeconform outcomes onto a
caller-provided inventory. Each inventory file has a repository-relative path and
resources with zero-based document indexes, API version, kind, name and optional
namespace. The caller must count document indexes consistently, including any empty
or non-resource documents, and bind both inputs to the same reviewed repository and
revision. Matching is exact and case-sensitive across the path, index and all identity
fields. A duplicate inventory path or document index is invalid. There is no YAML
parsing, path resolution, schema lookup or identity inference.

Report statuses are `valid`, `invalid`, `skipped` and `unsupported-schema` (including
missing schemas as determined by the caller). A schema version is optional and is
preserved when supplied; it identifies the schema selected by the caller, not the
tool version. Identical report entries are deduplicated. Different outcomes or
schema versions for one resource produce `conflict` with the distinct alternatives; unmatched report identities
produce `unmatched-result` diagnostics. An inventory resource without a matching
entry is `unknown`, even when the report is empty. Neither unknown nor skipped nor
unsupported means valid. Results and diagnostics are sorted deterministically. Only
bounded identifiers and paths are returned, never arbitrary report text or object
bodies; identifiers themselves can still be sensitive metadata.

The inputs contain at most 10,000 files, resources in total, and report entries;
paths are at most 512 characters and identifiers at most 256. Relative paths use a
restricted character set with no dot segments. Malformed inputs throw a generic
error. The function does not mutate inputs or perform I/O. This is a normalized
contract, not a parser for the raw kubeconform JSON format. The caller must perform
normalization and distinguish missing schemas from other failures.

Every projected resource carries a `static_tool` evidence ceiling, not proof of tool
execution or authorization. Provenance must be independently authenticated by the
caller and kept separate from untrusted report data. The existing InfraSentry review
contract already limits Tier 0 evidence to static tool observations, and the existing
manifest illustration lists kubeconform; neither establishes execution. Runtime owners
must provide trusted snapshot binding, pinned tool execution, normalization and
integration. This helper is not exported from the shared entry point and does not run
a sandbox, modify manifests, ingest CI, verify deployment or inspect a cluster. The
remaining baseline tools and owner decisions about the full baseline remain open.
