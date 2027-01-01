# Gherkin background order drift

`detectGherkinBackgroundOrderDrift` compares caller-resolved feature and Rule
background sequences for retained scenarios matched by stable scenario ID and
feature path. It composes feature setup before the assigned Rule setup and
reports only pairs of surviving, uniquely identified steps whose relative order
changed. Each witness carries both step lines, both scenario locations, and
requirements authorized in both snapshots with an unchanged authorization
source. Added or removed steps and line movement do not create inversions.

Equal step text has no role in matching: the caller supplies stable step IDs.
Duplicate IDs in a composed setup make that scenario ambiguous and are skipped.
An incomplete snapshot, unknown Rule membership, or incomplete scenario
correspondence makes the result inconclusive. Work is limited to 10,000 input
records, 500 steps per background, and 1,000,000 pair comparisons; output is
limited to 1,000 witnesses. If the comparison budget is exceeded, witnesses are
omitted and the result is inconclusive.

This internal helper neither parses feature files nor fetches links. The caller
must bind identities, sequences, memberships, and authorized trace targets to
the reviewed revisions. It omits step contents and does not claim that any
scenario executed.
