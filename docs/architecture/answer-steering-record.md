# Answer steering projection

`projectAnswerSteering` derives a record from an accepted in-memory `PlanningSession`
using caller-supplied rules. The existing interview model already records rounds,
answers and reasons for engagement, and ensures that answers refer to questions in
the same session. It does not previously derive steering or next-question candidates.

A rule matches a question number and answer text exactly, without interpreting free
text. The caller supplies the selected answer reference, specialist, reason and
candidate identifiers. For each match the projection records the round, question,
answer reference, specialist, whether that specialist was newly engaged, and the
candidates affected. Existing engagements and their reasons are preserved. Distinct
triggers are recorded even when they engage the same specialist; the first matching
trigger supplies the reason for a newly engaged specialist. Candidate identifiers are
deduplicated in first-seen order. Identical repeated triggers are deduplicated and
conflicting effects for the same question, answer reference and specialist are
rejected. Unknown or duplicate answered questions are rejected. Rules for questions
absent from the session have no effect. Results are scoped to the session and
recomputed from scratch, so replaying the same inputs gives the same result.

Rules and their order are the caller's responsibility; question numbers are only
unique within a session, so callers must select appropriate rules for each session.
Answer references and candidates are opaque identifiers, not validated against an
option catalog. This projection trusts that the snapshot contains accepted answers;
it does not authenticate callers, update the session, persist records, compose the
next round or call a model. The integration owner must choose and supply rules and
connect this projection to durable acceptance and question composition. It does not
establish live behavior or fulfill the complete round-steering acceptance on its own.
