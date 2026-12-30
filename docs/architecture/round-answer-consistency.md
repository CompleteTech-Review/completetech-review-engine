# Round answer consistency

`composeInterviewRound` in `packages/planner/src/compose-interview-round.ts` produces
a single frozen snapshot covering the displayed interview body, returned `questions`
metadata, `optionMap`, and suggested `/answer` command.

## Offline contract

- The question array length is read once and must be between 1 and 3. A fourth
  question is rejected before inspecting any entries, even when invalid.
- Sparse question arrays and sparse option arrays are rejected via own-property index
  checks before reading elements.
- Each question entry, its `number`, `specialistId`, `prompt`, `whyItMatters`, and
  `options` array are captured once during validation. Non-object question or option
  entries are rejected.
- Each option entry, its `key`, `label`, `text`, and `reason` are captured once.
  Option keys must be primitive strings matching `/^[A-Z]$/u`; arrays such as `['A']`,
  boxed strings, and objects with `toString` are rejected.
- The `/answer` example command is derived from the first validated option of each
  captured question rather than rereading `input`. It therefore matches the displayed
  lines, `questions`, and `optionMap` even when option keys are nonalphabetical or
  input getters change between reads.
- Existing label uniqueness, `Not sure` text, single-line prose restrictions, and
  engaged-specialist membership checks are preserved.

## Out of scope

This offline contract does not change session storage, `/answer` command syntax,
live GitHub comment verification, or durable registration.
