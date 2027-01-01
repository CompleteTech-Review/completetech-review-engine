# Steering eligibility and draft contribution counts

The offline replay test in
`packages/planner/test/steering-contribution-counts.test.ts` composes
`projectAnswerSteering`, `composeSteeredInterviewRound`, and
`summarizeSpecialistEngagement` across one multi-round interview without adding
a ranking rule or changing interview policy.

## Eligibility vs participation

- **Eligibility** comes from `projectAnswerSteering`: exact answer matches
  produce `engagements`, trigger `records`, and `nextQuestionCandidates`. An
  answer that matches no rule adds no record or candidate. Becoming eligible
  allows a specialist's triggered question candidate to be selected in a round,
  and more specialists may become eligible than fit in a single three-question
  round.
- **Participation** comes from `summarizeSpecialistEngagement`: the draft count
  is the number of distinct `specialistId` values across questions actually
  asked in `rounds` and actual `recommendations`. Triggered-but-unused candidates
  and engaged specialists that neither ask a question nor make a recommendation
  do not increase the count.

## What the replay verifies

1. After round 1 answers, five newly eligible specialists are projected alongside
   the initial owner (six total), while an unrelated answer produces no trigger
   record and eligibility alone leaves the draft count at `1`.
2. Selecting four candidates in one call to `composeSteeredInterviewRound` is
   rejected by the three-question bound with no change to the session snapshot.
3. Selecting three candidates (including returning owner `owner`) records exact
   trigger references (`candidateId`, `roundNumber`, `questionNumber`,
   `answerRef`), enforces the three-question cap, and counts `owner` once across
   rounds 1 and 2.
4. Adding a recommendation from deferred specialist `api-shield` (plus repeated
   contributions from `owner` and `security`) adds `api-shield` without asking a
   question from it and keeps repeated contributors counted once.
5. Asking a triggered question from deferred specialist `reliability` in round 3
   adds `reliability` when it actually contributes, while triggered-but-unused
   `unused-candidate` stays excluded from the summary.

At each step, the test independently enumerates distinct owners from the asked
questions and recommendations in first-appearance order and compares that set to
`summarizeSpecialistEngagement`.

## Scope and boundaries

This replay is deterministic and offline. It does not choose or rank candidates,
modify round-composition or steering policy, parse live comments, persist
drafts, or verify external specifications.
