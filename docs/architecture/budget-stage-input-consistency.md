# Stage input consistency in workflow budget stop

`decideWorkflowBudgetStop` reads each stage and finding field once into an owned
local observation before validating or projecting the result. Previously, repeated
property accesses allowed changing getters or swapped objects to differ between
validation and output construction.

## What is captured once

- `stages` and each stage's `findings` array are verified with `Array.isArray`,
  their `length` is read once, each own index from `0` through `length - 1` is
  checked with `Object.hasOwn`, and each element is copied into a fresh dense
  array. Holes and inherited numeric entries remain rejected.
- Each stage's `id`, `required`, `status`, and `findings` properties are read once.
  Uniqueness checks, pending-stage findings rejection, stage status mapping, and
  completeness computation all use those single captured values.
- Each finding's own enumerable properties are copied once into an owned plain
  object before reading `agentId`. The specialist schema is selected from that
  captured `agentId`, the owned object is parsed with that schema (or the base
  `FindingSchema` for non-specialists), and the parsed `agentId` is checked to
  match the captured value so the retained finding cannot drift from the schema
  used to validate it.

## Scope

This hardens only the local stage-snapshot projection in
`apps/worker/src/workflow-budget-stop.ts`. It does not change spend-cap evaluation,
core schema exports, distributed budget enforcement, workflow orchestration, or
paid execution.
