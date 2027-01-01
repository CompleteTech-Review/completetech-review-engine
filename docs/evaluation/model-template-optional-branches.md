# Offline review of optional prompt template variable branches

`reviewModelTemplateOptionalBranches` compares two revisions of caller-normalized prompt template branch trees and reports newly reachable reads of optional variables outside a presence guard. Templates are never rendered, and raw prompt text or fallback values are never accepted or retained.

## Input and branch propagation

- Each revision is an inventory of templates identified by unique `templateId`. Each template declares its input optionality (`inputs` with unique `variableId` and boolean `optional`) and a normalized `body` tree of `literal`, `substitution`, and `conditional` nodes.
- Non-optional inputs (`optional: false`) start known `present` at the template root. Optional inputs (`optional: true`) start unknown.
- Each `conditional` node tests either `present` or `absent` for a declared variable and propagates the resulting `present`/`absent` state down `thenBranch` and `elseBranch`. Branches that contradict an already-known state along the active path are skipped as unreachable.
- Presence knowledge is scoped to child branches and never leaks to subsequent sibling nodes after a conditional.
- A reachable `substitution` is an unguarded read when its `variableId` is declared `optional: true`, `hasFallback` is `false`, and `variableId` is not known `present` on that branch.
- Revisions are compared by `(templateId, useSiteId, variableId)`. Pre-existing unguarded reads are not re-reported. New unguarded reads report `templateId`, `useSiteId`, `variableId`, `line`, and the ordered `conditionPath` of steps from root to use site. Diagnostics sort deterministically and inputs are not mutated.
- Every result and diagnostic carries `evidenceLevel: 'model_inferred'`.

## Bounds and fail-closed behavior

- Input bounds: at most `256` templates per inventory, `256` inputs per template, `2,000` tree nodes per template, `1,000` children per block, `12` nested conditional levels, `36` raw object levels, `1,000` width per object/array, `20,000` raw values per inventory, and `128`-character validated identifiers.
- Output bound: at most `512` diagnostics. Exceeding the output ceiling returns `status: 'inconclusive'` rather than silently truncating findings.
- Malformed trees, cycles, accessor properties, sparse arrays, extra fields (including raw prompt text or fallback content), duplicate template/input/use-site IDs, undeclared variables, and explicit `{ kind: 'unknown' }` or unrecognized branch conditions all return `status: 'inconclusive'`.

Run the unit tests with one worker:

```sh
pnpm --filter @ctr/evidence exec vitest run test/model-template-optional-branches.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Limits

This is a private offline helper in `@ctr/evidence`; runtime wiring and public package exports are unchanged. It does not parse template languages, render prompts, evaluate compound or runtime expressions, resolve dynamic variable names, or prove template safety or model behavior. Callers remain responsible for accurate template normalization, stable `useSiteId` assignment across revisions, and accurate input optionality declarations.
