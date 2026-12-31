# Offline Helm container environment variable ordering checks

`findHelmContainerEnvOrderRegressions` compares ordered environment variable
declarations in caller-decoded Helm workload snapshots (`before` and `after`).
It detects regressions where a literal Kubernetes dependent environment variable
expansion (`$(NAME)`) previously resolved against an earlier declaration in the
same container and now appears before (or at) that explicitly declared source.

The existing `checkHelmEnvReferences` check validates ConfigMap and Secret
references from `envFrom` and `valueFrom`; this module complements it by
checking declaration order within a single container's `env` list.

## Scoped identity and matching

Workloads and containers are matched strictly by:

`(apiVersion, kind, namespace, name, containerScope, container.name)`

- Ordinary `containers` (`containerScope: 'container'`) and `initContainers`
  (`containerScope: 'initContainer'`) are isolated even when they share a name.
- An omitted `namespace` remains distinct from every explicit namespace.
- Workloads with identical variable names never cross-resolve or interfere.

## Supported expansion subset

Parsing inspects literal `value` strings using a bounded linear-time scanner:

- Supported syntax: `$(NAME)` where `NAME` matches
  `^[A-Za-z_][A-Za-z0-9_.-]{0,252}$`.
- Escaping: `$$` represents a literal `$` and does not begin an expansion.
  Even dollar-sign runs such as `$$(NAME)` and `$$$$(NAME)` are treated as
  literal text; odd runs such as `$$$(NAME)` yield a reference to `NAME`.
- Multiple uses of the same source inside one value are counted in `useCount`.
  Multiple consumers referencing the same source are reported independently.
- Sources declared by either literal `value` or `valueFrom` satisfy the
  declaration-order check when placed earlier in the same container's `env`
  list.
- Shell-style `$VAR`, `${VAR}`, unclosed `$(VAR`, and expressions whose names
  do not match the supported identifier pattern are ignored.

## Classification and value redaction

- `findings`: references that were `resolved` in `before`
  (`sourceIndex < consumerIndex`) and are now `out-of-order` in `after`
  (`sourceIndex >= consumerIndex`).
- `preExistingOutOfOrder`: out-of-order references that were not previously
  resolved in the matching container.
- `unresolvedReferences`: references whose source is not explicitly declared in
  the container's `env` list.
- Returned objects contain only variable identities, declaration indices,
  `sourceKind` (`'value' | 'valueFrom'`), `useCount`, workload/container
  identities, and template/document source coordinates. Literal `value`
  strings, `valueFrom` objects, and `envFrom` objects are never copied into the
  result.

## Limitations and uncertainty

Resolution is withheld and a structured entry is added to `limitations` when:

- Either render snapshot is `incomplete` or `failed` (`incomplete-render` /
  `failed-render`, returning `status: 'inconclusive'` and empty `findings`).
- A container declares duplicate env variable names
  (`duplicate-env-declaration`).
- A container declares `envFrom` entries (`env-from-present`).
- A container indicates implicit environment sources via `hasImplicitEnv` or
  `implicitEnvNames` (`implicit-env-source`).
- A container observation is marked incomplete via `envComplete: false`
  (`incomplete-container-env`).

Inputs are bounded to 10,000 templates, documents, containers, `env` entries,
`envFrom` entries, and `implicitEnvNames`, and 65,536 characters per literal
`value`. Every finding, reference, and limitation is capped at `static_tool`.
This module does not execute Helm, render charts, contact a cluster, or read
secrets.
