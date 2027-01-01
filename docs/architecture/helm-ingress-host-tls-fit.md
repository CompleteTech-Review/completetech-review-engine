# Offline Helm Ingress host TLS fit comparison

`compareHelmIngressHostTlsFit` compares declared `networking.k8s.io/v1` Ingress
rule hosts with TLS host coverage across two normalized renders of the same Helm
chart. It identifies retained literal rule hosts that were listed in that
Ingress's `spec.tls[].hosts` in the `before` render but omitted in the `after`
render, even when every referenced Secret still exists or resolves.

## Supported input

- `before` and `after`: snapshots containing `render` (`chart.name`,
  `chart.version`, and `renderRevision`) and `ingresses`.
- Both snapshots must share the same `chart.name`; otherwise
  `chart identity mismatch` is thrown.
- Every Ingress inside a snapshot must carry the exact same `render` identity as
  its snapshot; any mismatch throws `render identity mismatch`.
- Each Ingress entry allows only `render`, `path`, `resource` (`documentIndex`,
  `apiVersion: 'networking.k8s.io/v1'`, `kind: 'Ingress'`, `name`, optional
  `namespace`), and `spec` (`rules`, `tls`). Unexpected fields such as Secret
  payloads are rejected.

All arrays, paths, identifiers, and host strings are bounded and validated using
the same limits as `helm-ingress-tls-references.ts` (`10000` item cap, path and
identifier checks, `253` character host cap). Duplicate `(path, documentIndex)`
coordinates and duplicate `(namespace, name)` Ingress identities within the same
render are rejected. Omitting `resource.namespace` defaults to `default`.

## Matching and findings

Ingresses are matched across renders by `(namespace, resource.name)`. Hosts are
normalized to lowercase with any trailing dot removed. Duplicate rule or TLS
hosts are deduplicated while retaining all sorted `beforeRuleIndices`,
`afterRuleIndices`, and `beforeTlsIndices`.

A finding (`code: 'ingress-host-tls-omitted'`) is emitted only when:

1. The host is a literal rule host present in both `before` and `after` for that
   same Ingress (removed routes and removed Ingresses are not flagged).
2. The host was explicitly listed in at least one `spec.tls[].hosts` entry of
   that same Ingress in `before`.
3. The host is omitted from all `spec.tls[].hosts` entries of that same Ingress
   in `after` (coverage in another Ingress does not suppress the finding, and
   renaming `secretName` while keeping the host listed retains coverage).
4. The `after` Ingress does not contain a default TLS entry (omitted or empty
   `hosts`) or a wildcard TLS pattern that could cover the host.

Findings are sorted deterministically by `namespace`, `resourceName`, and
`host`. Each finding preserves `beforeSource`, `afterSource`, rule indices,
previous TLS entry indices, and sorted unique `beforeSecretNames` from `before`
TLS metadata.

## Unsupported cases and evidence limits

The following shapes cannot be evaluated reliably offline without
controller-specific rules or live cluster state and are counted under `skipped`:

- `wildcardRuleHosts`: rule hosts containing `*`.
- `defaultRuleHosts`: rule entries with omitted or empty `host`.
- `wildcardTlsHosts`: TLS `hosts` entries containing `*`.
- `defaultTlsEntries`: TLS entries with omitted or empty `hosts`.
- `ambiguousCoverageHosts`: retained literal hosts omitted from explicit literal
  TLS entries in `after` where a wildcard or default TLS entry could still apply.

Non-standard wildcard TLS patterns (those not starting with `*.`) are treated
conservatively as potentially matching so false positives are withheld.

All findings are emitted at `evidenceLevel: 'static_tool'` with
`evidenceCeiling: 'static_tool'`. This helper is internal to `@ctr/evidence`,
runs purely offline on caller-supplied normalized metadata, and does not read
Secret contents, assess certificates or expiry, inspect live traffic, evaluate
Ingress controller defaults, or determine cluster availability.
