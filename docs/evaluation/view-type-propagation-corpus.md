# View type propagation evaluation corpus

`view-type-propagation-v1` is an offline synthetic evaluation of
`traceMigrationViewTypeLineage`. It covers renamed view outputs, a diamond with
one qualified destination reached through two paths, same short names in
another schema, unrelated sibling-column projections, and cast, computed, and
missing-metadata edges. A depth-limited chain checks that traversal exhaustion
is reported as uncertainty. No SQL is parsed or executed and no database is
accessed.

Expected qualified `(schema, view, column)` destinations and uncertainty
boundaries are authored in the fixture independently of the implementation's
result. Each actual destination can match one expected destination at most
once, so duplicates cannot inflate the score. Witnesses must start at the
changed table column, continue from each preceding view output, end at the
reported destination, and consist of edges present in the fixture.

Precision and recall use exact qualified output identity over determinate
cases. The clean sibling-column case contributes to false positives. A case
with depth exhaustion is checked for its known reached output and exact
uncertainty, but excluded from the clean negative score: outputs beyond the
limit are unobserved, not evidence that downstream views are unaffected. The
suite also reruns the diamond case with reversed edge order and requires an
identical result.

This corpus measures graph traversal against caller-normalized synthetic
edges. It does not measure SQL parsing, inventory completeness in a live
database, engine-specific cast behavior, or correctness of caller supplied
projection metadata. Cast and computed edges are treated as known traversal
barriers by the helper; their downstream outputs are outside this passthrough
evaluation.
