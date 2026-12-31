# Receipt approved roster binding

`renderReceiptApprovedRosterBindingComment` accepts the ordered approved object
roster and a separate complete repository inventory. It derives the diff with
`planObjectDiff` and derives receipt counts from the roster, then delegates to
the existing Project and first-view receipt composition. The existing comment
text and downstream readback checks remain in force.

The receipt binding must exactly match its approved binding. The derived plan
is the only plan passed into the readback chain, so evidence for a different
roster cannot pass merely because its object counts happen to match. Readback,
issue number, readiness, Project URL, and first-view URL observations retain
their existing exact binding and identity checks.

This offline composition does not establish approval authority, prove the
inventory's freshness or completeness, authenticate caller-supplied evidence,
or post a comment. Those remain caller responsibilities.
