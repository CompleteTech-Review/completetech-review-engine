# Offline Helm workload environment reference checks

`checkHelmEnvReferences` resolves normalized Helm workload environment references
(`envFrom` objects and `valueFrom` key references) against ConfigMap and Secret
key metadata from the same render snapshot. It reuses the existing Helm chart
identity (`name` and `version`), `renderRevision`, `completeness` and document
source conventions (`templatePath` and `documentIndex`).

## Supported inputs

Each render snapshot supplies:

- `chart` and `renderRevision` using the Helm render identity format
- `completeness`: `complete`, `incomplete`, or `failed`
- `authority`: `authoritative` or `non-authoritative`
- `objects`: ConfigMap and Secret entries with `kind`, `name`, optional
  `namespace`, `source` coordinates, and key metadata (`keys`) only
- `workloads`: workload identities (`apiVersion`, `kind`, `name`, optional
  `namespace`, `source`) and their containers' `envFrom` and `valueFrom`
  references

Value-bearing fields (`data`, `stringData`, `binaryData`, `values`, `value`,
`secret`, `secretValue`) are rejected on inventory objects and references, and
arbitrary caller fields are not copied into the result.

## Resolution and classification

- References resolve strictly by `(targetKind, workload.namespace, targetName)`
  and, for `valueFrom`, by key membership in that object's `keys` metadata.
- Two containers sharing a reference are evaluated and reported independently.
- Optional missing references (`optional: true`), externally supplied references
  (`origin: 'external'`), and unknown references (`origin: 'unknown'`) are
  returned in separate arrays from required findings.
- When an optional `baseline` snapshot is supplied with a matching chart name and
  `renderContext`, `missingRequired` contains only newly missing required
  references or keys, while previously missing entries are placed in
  `preExistingMissing`.
- Ordering and document coordinates do not affect finding identity, so reordered
  multi-document templates produce equivalent sorted findings.

## Completeness and limits

Missing references are reported only when every evaluated snapshot is both
`complete` and `authoritative`. Incomplete or failed renders yield
`render-unavailable`; non-authoritative inventories yield
`non-authoritative-inventory`; mismatched `renderContext` keys yield
`incomparable-render-context`.

Inputs are bounded to 10,000 objects, workloads, containers, references and keys
per snapshot. Every finding and diagnostic is capped at `static_tool`. This
module performs no cluster access, Helm execution, template rendering, secret
reading, or provenance verification.
