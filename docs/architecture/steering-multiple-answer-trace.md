# Multiple-answer steering provenance trace

`composeSteeredInterviewRoundTrace` is an internal companion to
`composeSteeredInterviewRound` in `packages/planner/src/steered-round-selection.ts`.
It shares the same `projectAnswerSteering` projection, candidate validation,
specialist engagement check, round bound (one to three questions), and
`composeInterviewRound` rendering path, with no new question policy or durable
writes.

Where `composeSteeredInterviewRound` keeps its existing single-trigger output
(the first matching record's `candidateId`, `roundNumber`, `questionNumber`, and
`answerRef`) for current consumers, `composeSteeredInterviewRoundTrace` groups
every matching record for each selected candidate. Each entry in `traces` keeps
distinct `(roundNumber, questionNumber, answerRef, specialistId)` triggers in
projection order and suppresses identical repeats. Private answer text is never
copied into the trace or rendered question body, and each selected question is
still rendered once.
