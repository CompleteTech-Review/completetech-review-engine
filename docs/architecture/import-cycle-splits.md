# Offline import cycle splits

`compareImportCycleSplits` compares complete normalized `ImportModule[]`
inventories by reusing `compareImportCycles`. It inherits the comparator's
identifier rules, 1,000 module and 10,000 edge limits, duplicate edge handling,
stable ordering, and fixed invalid-input error. It neither extracts imports nor
renders diagrams.

Each result corresponds to an old cyclic strongly connected component with at
least two distinct cyclic components in the head graph that contain members of
the old component. Each surviving group includes its full head component and
the real deterministic witness supplied by `compareImportCycles`, including
self-loop witnesses. `status` is `split` when all surviving groups stay within
the original members, or `split_with_outsider_merger` when a surviving component
also contains a head-only outsider. Old members absent from the head inventory
are listed as `deletedModules`; members still present but absent from surviving
cyclic groups are listed as `repairedModules`.

An old component with only one surviving cyclic group is not a split report,
and a complete repair produces no report. Removed or isolated members do not
count as cyclic groups. Results are sorted by module identity and retain only a
`static_tool` evidence ceiling. They do not establish inventory provenance,
graph completeness, tool execution, policy violations, or runtime behavior.
