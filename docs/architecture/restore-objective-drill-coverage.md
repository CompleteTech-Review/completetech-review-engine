# Restore objective drill coverage

`evaluateRestoreObjectiveDrillCoverage` evaluates a caller supplied roster of
recovery targets using the offline restore objective normalizer. Each roster
entry supplies its own finding fingerprint, existing evidence level, and RTO
and/or RPO objective. Measurements are assigned only to their named target, so
another target cannot fill a missing measurement or reproduce a finding for it.

The result reports target level evidence and objective comparisons as well as
an aggregate evidence level. `met`, `exceeded`, and `unavailable` distinguish an
observed breach from a missing measurement or objective. Durations retain the
normalizer's safe integer millisecond comparison across `ms` and `s`. Duplicate
target definitions are rejected. Complete snapshots with no measurements say
that CI evidence is unavailable; incomplete snapshots retain unknown wording.
Existing stronger evidence is preserved for each roster finding.

The fixtures are bounded local inputs. They test shared fingerprints, missing
target measurements, aborted and completed drill statuses, mixed duration
units, duplicate target definitions, scope mismatch, absent evidence wording,
and stronger existing evidence. They do not authenticate customer reports,
schedule drills, select objectives, execute restores, make network calls, or
prove customer CI integration. Repository, installation, and reviewed head
must be supplied consistently by the caller. Live intake and disclosure
approval remain open under #591 and dependencies #611 and #612.
