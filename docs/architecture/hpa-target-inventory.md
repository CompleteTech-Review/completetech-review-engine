# Offline HPA target inventory comparison

`compareHpaTargetInventory` is a separate offline comparison that addresses the
`target-unverified` gap in `assessHpaBaseline` without changing replica policy,
connecting to Kubernetes, or applying manifests.

An authorized caller supplies:

- `headSha` and `clusterScope` for the review scope.
- Already decoded changes containing a repository `file`, optional `line`, and
  parsed `manifest` object (up to 100 changes, paths up to 1024 characters).
- A caller-supplied `inventory` with `headSha`, `clusterScope`, `complete` flag,
  and up to 1,000 target observations (`namespace`, `apiVersion`, `kind`, `name`,
  and optional `scaleSubresource`).

## Scope binding and refusal

The comparison refuses inventories whose `headSha` or `clusterScope` does not
match the review input. It also refuses malformed scopes and oversized batches.
A refused request throws before producing any observations.

## Exact identity matching and outcomes

Only `autoscaling/v2` `HorizontalPodAutoscaler` manifests are inspected; all
other objects and API versions are ignored. Matching compares `namespace`,
`apiVersion`, `kind`, and `name` exactly without trimming or defaulting.

- `invalid-target`: `spec.scaleTargetRef` is missing a nonempty `apiVersion`,
  `kind`, or `name`.
- `missing-namespace`: `metadata.namespace` is omitted, empty, or
  whitespace-only. No `default` namespace is guessed.
- `target-declared`: the target matches a unique inventory entry.
  `scalingSupport` stays `unknown` unless `scaleSubresource` is explicitly
  supplied as `supported` or `unsupported`.
- `target-absent`: the target is not present in a `complete` inventory that has
  no duplicate identities.
- `coverage-unknown`: the target is not present, and the inventory is either
  incomplete or contains conflicting duplicate identities.
- `inventory-conflict`: two or more inventory entries share the same exact
  `(namespace, apiVersion, kind, name)` identity.

Every observation retains the manifest `file` and optional `line`, binds to the
input `headSha` and `clusterScope`, and keeps `evidenceLevel` at
`model_inferred`.

## Limits

This helper does not parse YAML, authenticate callers, query live clusters, or
prove runtime scaling behavior. Absence of an observation is not proof that a
manifest is valid or deployable. Connecting it to an authorized specialist run
and collecting real cluster inventory remain integration work.
