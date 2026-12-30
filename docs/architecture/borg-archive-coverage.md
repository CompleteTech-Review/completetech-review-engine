# Borg archive coverage review

`reviewBorgArchiveCoverage` compares caller-normalized retention jobs with explicit
required archive series. A requirement binds a series to one repository, archive
selector, interval, and minimum retained count. A job can contribute only when all
four scope fields match and its selector is marked `exact`. Counts equal to the
minimum are covered; lower counts are insufficient.

Pattern or unknown selectors and unknown counts stay uncertain. Multiple observations
for the same scope are retained with every source location; differing declared counts
make the scope uncertain. Repeated identical records remain visible and do not create
a conflict by themselves. Jobs without a matching requirement are reported as
unrequired scope and cannot establish coverage.

A required scope with no matching job is `absent` only when the supplied inventory is
complete. Incomplete inventories remain uncertain. Results and each assessment carry
`model_inferred` attribution and source file and line references.

This internal offline review does not choose retention defaults, contact Borg or
storage, execute pruning, inspect archive contents, or establish successful recovery.
The caller is responsible for the integrity and completeness of normalized inputs.
Sandbox execution is unchanged.
