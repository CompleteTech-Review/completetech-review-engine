# Feedback acceptance-drop notification formatting

`formatFeedbackAcceptanceDropNotification` formats the offline result from
`detectFeedbackAcceptanceDrops`. It reports the agent and full series identity,
both observation timestamps and count breakdowns, the precision change, and
finding references that the caller has already authorized.

## Reference binding

A reference is eligible only when tenant, agent, preset, provider, model, model
revision, current observation timestamp, and finding ID all match the candidate.
Missing and duplicate matches are explicitly reported as unavailable. Repeated
finding IDs in different revisions remain separate because revision is part of
the match key. The formatter emits only opaque internal reference IDs; it never
constructs or interpolates URLs, and it does not include feedback text.

Reference IDs are sorted for stable output. At most 20 resolved references and
20 unavailable finding IDs are shown for each candidate; any remainder is
reported as omitted. The formatter accepts at most 100 candidates and 10,000
authorized reference records. An empty detector result formats as an empty
string.

This module does not fetch references, choose production thresholds, deliver
messages, or provide dashboard behavior. Authorization and reference lookup
remain the caller's responsibility.
