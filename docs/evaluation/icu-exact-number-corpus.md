# ICU exact numeric selector corpus v1

`icu-exact-number-corpus-v1` is a small, fictional, versioned replay corpus for
`compareIcuExactSelectors`. Its inputs are already parsed FormatJS observation
objects; the replay does not parse ICU strings, load locale data, infer
translations, or contact external evaluation services. Expected labels are
authored independently in the fixture and include the full diagnostic identity:
message, selector argument and kind, branch path, selector, and source and target
locations where applicable.

The seven cases cover a disappearing cardinal exact selector with category names
retained, a disappearing decimal ordinal selector, the same argument in distinct
outer branches, reordered selectors, a corrected translation, an added target
selector, and a missing message. The outer-branch case leaves one branch's exact
selector present while the other disappears, demonstrating that a neighboring
branch cannot satisfy it. Vitest asserts the complete case ID list so additions
or removals require an explicit corpus test update.

From the repository root, replay locally with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/icu-exact-number-corpus.test.ts --maxWorkers=1
```

The available parsed cases produce measured precision 1.0 and recall 1.0
(3 true positive diagnostics, 0 false positives, 0 false negatives). One missing
target message is reported separately as unavailable for selector evaluation;
its message-coverage diagnostic is checked but excluded from the selector
precision and recall denominator. The test also perturbs a selector label and
verifies it scores as one false positive and one false negative.

This measures only the seven named synthetic cases against their independent
labels. It does not measure production traffic, translation quality, the full
LocaleGuard surface, or any per-agent floor, and it does not change floor
selection, production code, external evaluations, or CI policy.
