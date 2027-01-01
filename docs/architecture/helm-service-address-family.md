# Offline Helm Service primary IP family drift review

`compareHelmServiceAddressFamily` compares two offline `projectHelmRenderInventory`
outputs and detects retained `v1` `Service` resources whose explicitly declared
primary IP family (`ipFamilies[0]`) changed between renders. Findings are emitted
under `helm-service-address-family/v1` with `evidenceCeiling: 'static_tool'`.

## Matching and ordering

- Services are indexed by their `helm-render-inventory` identity (`apiVersion`,
  `kind`, `name`, optional `namespace`) and source location (`templatePath`,
  `documentIndex`).
- Caller-supplied Service observations must match a `v1` `Service` in the
  corresponding render inventory on namespace, name, and source location;
  mismatches, duplicates, and oversized inputs throw `invalid normalized input`.
- Retained Services are compared in deterministic sorted identity order, and
  Services with the same name in distinct namespaces remain separate.
- `ipFamilies` order is preserved so reordering `['IPv4', 'IPv6']` to
  `['IPv6', 'IPv4']` reports a `service-primary-ip-family-changed` finding with
  both primary values, both ordered `ipFamilies` lists, and both template source
  references.
- Appending or removing a secondary family while `ipFamilies[0]` stays the same
  is reported separately in `secondaryFamilyChanges`
  (`service-secondary-ip-family-added` or `service-secondary-ip-family-removed`).
- Changes to `ipFamilyPolicy` alone do not emit a primary family change finding.

## Supported subset and explicit uncertainty

- Supported IP families are `IPv4` and `IPv6`.
- `ExternalName` services on either side of the comparison are excluded without
  findings or uncertainty entries.
- Omitted or empty `ipFamilies` (including cluster-assigned values) are reported
  in `unassessed` with `unknown-ip-family`.
- Unsupported IP family entries are reported in `unassessed` with
  `unsupported-ip-family`, and duplicate entries in `ipFamilies` are reported
  with `duplicate-ip-family`.
- Retained Services missing a before or after observation are reported in
  `unassessed` with `prior-render-data-unavailable` or `render-data-unavailable`.
- Incomplete or failed render inventories return `status: 'inconclusive'` with a
  `render-unavailable` diagnostic and no drift findings.

## Non-goals and bounds

- The helper is internal and offline. It does not invoke Helm, inspect IP
  addresses (`clusterIP`, `clusterIPs`, `externalIPs`), infer cluster defaults,
  contact a cluster, or conflate address-family changes with port or selector
  drift.
- Lists are bounded to 10,000 entries, identifiers to 256 characters, and
  template paths to 512 characters.
