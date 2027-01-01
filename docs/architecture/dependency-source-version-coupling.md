# Dependency source/version coupling

`analyzeDependencySourceVersionCoupling` is a package-private static analyzer. It reconstructs the head inventory from a complete base inventory and the normalized dependency review delta, applying the binding and completeness rules used by dependency version coexistence. A removal must match both the base source and exact version. Partial inputs produce no conclusions.

The analyzer compares exact `(source, version)` pairs grouped by ecosystem and package, while each reported pair retains its manifest. It emits removed and added pairs only when both the package's source set and version set are unchanged. This identifies swaps and rotations without labeling ordinary version upgrades, new sources, or unchanged inventories.

The evaluation fixture `fixtures/evaluation/dependency-source-version-coupling-v1.json` contains two-source swap, three-way rotation, unchanged, upgrade, source addition, and unrelated package cases with explicit expected groups. Results are `static_tool` attribution only. The analyzer makes no claim about compatibility, provenance trust, completeness truth, or live dependency data.
