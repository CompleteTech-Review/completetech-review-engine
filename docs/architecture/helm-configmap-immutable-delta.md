# Offline Helm ConfigMap immutable delta check

`compareHelmConfigMapImmutableDelta` compares two caller-decoded Helm render
observations for the same chart name and matching render context to find retained
`v1` `ConfigMap` resources whose previous `immutable: true` flag prevents an
in-place update.

## Behaviour

- Matches rendered `v1` `ConfigMap` documents by exact identity
  `(apiVersion, kind, namespace ?? null, name)`. An omitted namespace is kept
  distinct from `default` and from every explicit namespace.
- Compares normalized SHA-256 digests for `data` and `binaryData` key entries
  independently of key order. Reports sorted `addedKeys`, `removedKeys`, and
  `changedKeys` together with source coordinates (`templatePath`, `documentIndex`).
  Raw values and digests are never included in the output.
- Reports attempted removal of immutability (`immutable-flag-removed`, when
  `before.immutable === true` and `after.immutable` is `false` or omitted)
  separately from payload changes (`immutable-payload-change`). Both findings
  are emitted when both conditions occur on the same resource.
- Ignores metadata-only edits (`labels`, `annotations`, etc.), newly immutable
  objects (`false`/omitted to `true`), and resource replacements under a new
  name.
- Isolates duplicate identities and malformed `ConfigMap` documents with
  `duplicate-identity` and `malformed-configmap` diagnostics instead of emitting
  findings for those identities.
- Produces deterministic sorted output for findings, diagnostics, key diffs, and
  duplicate source coordinates.

## Provenance and evidence ceiling

`static_tool` is assigned only when both observations are marked `complete`,
share the same chart name and `renderContext`, pass all envelope and schema
checks, and have no duplicate or malformed entry for the reported resource.
Incomplete or failed renders, incomparable render contexts, duplicate
identities, and malformed `ConfigMap` entries carry `evidenceLevel: null` and
never receive `static_tool`.

## Input assumptions and limits

- Bounded decoded inputs: at most 10,000 templates, 10,000 documents, 1,000 keys
  per ConfigMap, 50,000 total keys, 1 MiB per value string, 16 MiB total value
  bytes per observation, 10,000 findings, and 10,000 diagnostics.
- `data` and `binaryData` values are expected to be strings and are digested as
  UTF-8 with section domain separation (`data\0` / `binaryData\0`); `binaryData`
  is not base64-decoded or whitespace-stripped.
- Operates strictly offline as an internal helper. It is not re-exported from
  the package root.
- It does not execute Helm, contact a cluster, infer rollout strategy, verify
  caller-supplied provenance claims, or assert that a live upgrade failed.
