# Model prompt template loop variable shadowing

`compareModelTemplateLoopBindings` compares caller-supplied normalized prompt template trees before and after an edit. Each snapshot identifies its `templateId` and contains a tree of `loop` nodes (carrying stable `loopId`, `variable`, `collectionId`, and `children`) and explicit `placeholder` nodes (carrying stable `occurrenceId` and `variable`).

The comparator walks each tree using a lexical scope stack. On entering a `loop`, its binding site is pushed onto the stack; on leaving the loop, it is popped so subsequent sibling placeholders resolve back to the enclosing outer scope. Placeholders are matched across snapshots strictly by `occurrenceId`. When a retained reference previously bound to one `collectionId` now resolves to a different `collectionId` and an outer enclosing loop for the prior `collectionId` is shadowed by the same variable name, the helper emits `loop-variable-shadowed` with the `templateId`, `occurrenceId`, `oldBinding`, and `newBinding` sites. Coordinated renames that preserve `collectionId` produce no diagnostic.

Inputs must be plain decoded data bounded to 20,000 visited values, depth 12, 1,000 entries per object or array, 2,000 loops and occurrences, and 512 UTF-16 units per string or key. Because each nested loop consumes two JSON levels (`loop` object and `children` array), trees nested deeper than five to six levels exceed depth 12 and return `inconclusive`. Mismatched `templateId`, duplicate `loopId` or `occurrenceId`, missing occurrence correspondence, bound-to-unbound transitions, or malformed graphs also return one fixed `inconclusive` result with no partial diagnostics.

## Limitations

- The helper relies on caller-supplied normalized trees with stable `occurrenceId` and `collectionId` values; it does not parse raw template syntax, evaluate templates, inspect prompt values, or invoke models.
- It detects inner-loop shadowing where a retained reference switches to a different `collectionId` under a reused variable name. It does not infer semantic equivalence across unmapped occurrences, renamed collections, or removed loops.
- All outputs are labeled `model_inferred` with validator version `1.0.0`.
- The module stays internal to `packages/evidence/src/model-template-loop-binding.ts`; package exports, tool registrations, and runtime execution paths are unchanged.

## Rollback

Remove `packages/evidence/src/model-template-loop-binding.ts`, `packages/evidence/test/model-template-loop-binding.test.ts`, `docs/architecture/model-template-loop-binding.md`, and `.changeset/model-template-loop-binding.md`. No public exports, database schemas, or live workflows depend on this module.
