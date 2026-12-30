# RaceWatch jcstress result mapping

`assessJcstressRaceWatchFindings` maps a caller-normalized jcstress snapshot into
the existing bounded RaceWatch finding projection. The caller supplies the
repository and head scope, a consistent snapshot, and independent bindings from a
test ID, execution ID and outcome label to a finding fingerprint and verification
kind. The mapper never reads a finding identity from jcstress output.

Only a positively observed `forbidden` bucket in the exact bound test execution
supports a finding. Acceptable, interesting, unobserved and unclassified buckets
do not support it. A zero count, harness error, conflicting classifications for
the same test execution and outcome, or incomplete snapshot also cannot promote
evidence. Equal labels in different tests remain separate. The existing projection
retains stronger evidence and returns the same availability text for the card and
summary, including confirmed absence for an empty complete snapshot.

Repository mismatch and stale head are rejected. The mapper accepts only bounded
normalized identities, classifications, counts and bindings; it does not accept
or retain raw thread state or logs. The function is intentionally not re-exported
from the package entrypoint. It does not authenticate the producer, establish
repository authorization, construct normalized results, or change evidence
policy. Those facts and the independent finding bindings remain caller duties.
