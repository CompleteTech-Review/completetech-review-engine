# Dependency manifest version splits

`analyzeDependencyManifestVersionSplits` consumes the bound result of
`analyzeDependencyVersionCoexistence` and explains packages in its
`unchangedSplits` collection. It reports exact version sets at base and head,
retained manifests whose version changed, and added or removed manifests in
separate lists. A retained-manifest redistribution is a `version_exchange` when
per-version manifest counts are conserved; otherwise it is a
`version_count_change`. No manifest-to-manifest pairing is inferred for turnover.

The analyzer preserves the repository/base/head binding and `static_tool` evidence
ceiling. Incomplete coexistence results yield an inconclusive result with no
entries and an uncertainty reason. Version sets are exact strings. This reports
observed redistribution only; it does not judge compatibility, safety, or runtime
behavior.

The v1 local evaluation fixture has seeded and clean labels across ecosystems,
packages, manifests, and exact version sets. The focused test measures local
precision and recall. Its small synthetic corpus does not establish external
performance floors; those remain open for the evaluation owner to set.
