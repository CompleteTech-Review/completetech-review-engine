# Recorded inline noise budget audit

`auditRecordedInlineNoiseBudget` reports the inline noise budget for one trusted
recording and its pinned corpus and configuration. It runs
`replayRecordedEvaluation` over the complete recording before returning any rows;
a malformed partition in any case therefore rejects the entire report.

Each case reports the number of evaluated finding occurrences in the publisher's
partition, its configured inline cap, the actual inline comments, summary-only
occurrences, whether a nonempty case used up its cap, and a status. Occurrences are
counted from arrays, so repeated finding IDs count repeatedly. `zero_budget` marks a
case configured with cap zero, including a case with no findings; `no_findings`
marks a finding-free case with a positive cap. `capReached` is true when the case
has occurrences and inline comments equal or exceed its cap.

The denominator is evaluated finding occurrences, not distinct finding IDs, cases,
or pull requests. The report totals the occurrence, inline, and summary counts across
cases. Replay reconciles evaluated occurrences and inline comments against each
replayed case metric and the aggregate metrics; summary-only occurrences are the
remainder of the published partition. The configured cap total is a sum of per-case
caps, not a global capacity.

This report describes accepted offline dry-run publications. It does not include
comment bodies or file paths, publish to GitHub, or establish the platform's baseline
noise rate or live publishing behavior. Trust in the supplied corpus and recordings
remains the caller's responsibility.
