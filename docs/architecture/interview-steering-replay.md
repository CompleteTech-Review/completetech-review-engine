# Offline interview steering replay

The replay test in `packages/planner/test/interview-steering-replay.test.ts` connects
`composeInterviewRound`, `createPlanningInterviewModel` and
`projectAnswerSteering` across two rounds. It opens three first-round questions,
resolves selected letters through the composed option map, and records the
displayed answer text. A caller-supplied exact rule adds the data-guard specialist
and supplies candidates for the next round. The test composes and opens the
follow-up question with that owner, then confirms numbering, option labels and
reasons, the three-question cap, and preservation of all earlier answers.

The replay includes a displayed `Not sure` answer and an unrelated answer that do
not trigger steering. A second session in another tenant reuses the repository,
session key and question number; its distinct answer does not inherit the first
session's projection or engagement. Steering rules are explicit test inputs. They
do not parse live comments, establish permissions, write drafts, or select a model.
Those behaviors remain outside this offline replay.
