# RaceWatch finding collection projection

`assessRaceWatchFindings` applies one caller-authorized RaceWatch snapshot to a
head-bound collection of findings. It delegates every evidence-level decision to
`assessRaceWatchEvidence`, preserves finding order and unrelated finding fields,
and rejects duplicate fingerprints and findings from another head. The snapshot
availability card and summary are identical for the whole collection, including
when the collection is empty: a complete empty snapshot means confirmed absence
from that snapshot, while an incomplete snapshot means availability is unknown.

The collection is limited to 2,000 findings and 20,000 finding-to-observation
comparisons. The existing single-finding assessor also bounds the snapshot to
2,000 observations. A finding is promoted only by a matching, supporting
observation with trusted test or runtime verification; non-supporting results do
not promote it, and stronger existing evidence is retained.

The caller must independently execute or otherwise verify the detector or test,
establish that its result supports the specific finding, and correlate that
observation to the finding fingerprint. Fingerprints and verification facts
must come from a trusted process; report text, a tool name, path overlap, and
check status cannot establish them. The caller also owns authentication,
authorization, consistent snapshot construction, persistence, and publication.
This offline projection does not implement raw race report ingestion, live
integration, or publication.
