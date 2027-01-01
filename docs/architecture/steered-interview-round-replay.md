# Offline steered interview round replay

The replay suite in `packages/planner/test/steered-interview-round-replay.test.ts`
exercises a complete multi-round interview across `createPlanningInterviewModel`,
`composeInterviewRound`, `projectAnswerSteering`, and `composeSteeredInterviewRound`.
A test-only transition helper (`applySteeredInterviewRound`) connects those real
primitives across rounds without modifying production source files or public exports.

## Transition validation and state preservation

Before engaging any newly triggered specialist or opening the next round, the
test-only transition checks the current session snapshot from the interview model:

- The session must exist and remain in `interviewing` status; completed sessions
  are rejected before any engagement or round update.
- `session.rounds.length` must be strictly below `session.roundLimit`; sessions at
  the round limit are rejected before any newly triggered specialist is engaged.
- `projectAnswerSteering` and `composeSteeredInterviewRound` validate the explicit
  steering rules, selected candidate IDs (one to three), catalog resolution,
  answer-trigger provenance, specialist ownership, question-number uniqueness,
  prose restrictions, reasoned option labels (`Recommended`, `Standard practice`,
  `Caution`), `Not sure`, and `Why it matters` before any model write occurs.
- If a later selected question fails validation (for example, an unrelated
  candidate, an unresolved ID, a reused question number, an invalid `Not sure`
  option, an unengaged owner, or a fourth question) or if the session changes
  during validation, no earlier newly triggered specialist is partially engaged
  and no round is opened.

When validation succeeds, the transition engages each newly triggered specialist,
opens the composed round in `PlanningInterviewModel`, and preserves both:

- The per-question trigger answer references (`questionNumber`, `specialistId`,
  `candidateId`, `triggerRoundNumber`, `triggerQuestionNumber`, and `answerRef`)
  across rounds without copying raw answer text into provenance or rendered bodies.
- The accumulated `optionMap` across all opened rounds so subsequent `/answer`
  replies resolve option letters (including non-alphabetical keys and `Not sure`)
  through `parsePlannerCommand` and record the displayed option text cleanly.

## Scenarios verified

- A full three-round interview where Round 1 answers engage new specialists for
  Round 2, Round 2 answers engage an additional specialist and reuse an already
  engaged specialist for Round 3, and `finishInterview` closes the session.
- Two diverging answer branches starting from identical Round 1 sessions in the
  same model, confirming each branch engages only the specialists brought into
  scope by its own answers and rejects the other branch's candidates as unrelated.
- Atomic rejection of unrelated candidates, unresolved IDs, reused question
  numbers (both prior-round and intra-round), malformed options, unengaged owners,
  a fourth question, exhausted round limits, completed interviews, and re-entrant
  session completion during candidate reads.
- Section-by-section inspection of rendered round bodies across multi-specialist
  rounds, verifying that each question names its owning specialist and keeps its
  `Why it matters`, `Recommended`, `Standard practice`, `Caution` reasons, and
  `Not sure` choice attached to the right specialist.

## Offline boundary

This replay uses explicit synthetic `SteeringRule` definitions and caller-supplied
question catalogs in memory. It makes no model calls, performs no GitHub API
requests, and neither reads nor posts GitHub comments. The transition helper is
test-only and is not a durable workflow or production runtime orchestrator.

The following items remain outside this offline replay and stay open for owner
decisions or future integration:

- Owner approval of the posted question format (`#659`, `needs:decision`:
  reasoned `Recommended`, `Standard practice`, and `Caution` options plus
  `Not sure` and `Why it matters` on every question).
- Integration with the session-start contract (`#841` / `CTR-E19-F01-T02`),
  live GitHub comment ingestion and rendering, caller authentication and
  authorization, durable storage, and model-backed steering or candidate
  selection.
