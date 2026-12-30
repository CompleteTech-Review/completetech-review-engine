# Offline steered round selection

`composeSteeredInterviewRound` connects the existing answer steering projection to
`composeInterviewRound`. It takes an accepted `PlanningSession`, explicit
`SteeringRule` values, a caller supplied catalog of question candidates, and the
candidate IDs selected by the caller. Each selected candidate must be named by a
matching recorded answer trigger, and its question owner must be engaged in the
projected session. The operation rejects duplicate selections, duplicate catalog
IDs, unresolved candidates, question numbers already used in the session, and
selections outside the one to three question limit.

The result includes the composed round and, for each selection, the candidate ID
and the triggering round number, question number, and answer reference. It does
not copy the answer text into that provenance or into the rendered question.
Rendering and question validation continue through `composeInterviewRound`.
Inputs are caller supplied and the operation is deterministic and offline: it
does not choose steering rules, access GitHub, persist a round, or post comments.

The focused test covers multiple answer triggers, an answer that matches no
rule, an already engaged specialist, invalid ownership and candidate selection,
private answer text exclusion, and independent sessions.
