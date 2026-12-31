# Ordered release condition changes

`compareReleaseConditionOrderChange` compares bounded, flat, ordered condition
lists for one package subpath against explicit consumer condition profiles. Each
profile selects the first listed condition that is active; `default` is always
eligible and therefore behaves as an ordered fallback. The comparison reports a
before and after selection only when both selected paths are present in their
respective complete packed-file inventories and the paths differ. Different
condition keys that point to the same file are not reported as a switch.

Incomplete inventories, unresolved nesting, and selected paths absent from the
packed inventory make the result inconclusive and suppress affected selections.
Inputs are size bounded, duplicate conditions and profiles are rejected, and
diagnostics and switches have deterministic ordering. The evidence ceiling is
`static_tool`.

This check is internal to `@ctr/evidence`. It compares supplied static data; it
does not parse package manifests, resolve nested export conditions, load modules,
or establish that the caller extracted inventories from the claimed revisions.
The caller must supply accurate ordered lists, consumer condition sets, and
complete packed inventories. It has no runtime wiring or external tool access.
