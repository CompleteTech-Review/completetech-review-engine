# Dependency manifest containment

`buildDependencyManifestContainment(trusted, input, pairLimit?)` compares the exact
observed change sets of manifest paths in a normalized dependency review. Each set
contains ecosystem, package name, version, source and action tuples; duplicate rows
collapse through the dependency review normalizer. A binding mismatch or conflicting
record invalidates the input before comparison.

Complete inputs classify pairs as strict containment, equality, overlap or disjointness
and include the shared and distinguishing tuples. Incomplete inputs report only pairs
with at least one observed shared tuple. Their relation is `overlap`, and their
distinguishing lists are `null`, since missing pages prevent containment claims. Paths
with no observed tuple do not enter the comparison, so two empty inventories are never
matching evidence.

Pairs are ordered by their sorted manifest paths and capped at 100 by default. The
caller may select a limit from 1 through 500; `truncated` indicates that another
eligible pair existed. The 10,000 normalized input record bound and field limits are
inherited from dependency review normalization. This offline result has a
`static_tool` evidence ceiling and does not establish scanner execution, vulnerability
impact or file state.
