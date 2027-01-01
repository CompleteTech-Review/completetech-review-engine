# VisualGuard theme state collapse corpus v1

The [six synthetic PRs](../../fixtures/evaluation/theme-state-collapse-corpus-v1/corpus.json)
supply before and after token inventories for light and dark themes. Each PR
includes explicit component state pairs and independently written diagnostic
labels. The [comparator](../architecture/design-token-state-distinction.md)
receives only the inventories and pairs. A new loss requires distinct colors
before the edit and equal colors afterward in the same complete theme.

| PR                              | Expected result                                                                                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dark-only-collapse`            | Button default and hover converge on `#639AFF` through separate aliases ending at `blue.400` and `blue.500`. Light remains distinct, as does default versus focus in both themes. |
| `light-only-opaque-equivalence` | Only light Link default and hover converge. The terminals `ink` and `accent` spell the same opaque sRGB value as `#1a2b3c` and `#1A2B3CFF`.                                       |
| `renamed-aliases`               | Both themes retain distinct colors after the intermediate aliases change names.                                                                                                   |
| `existing-collapse`             | Dark already has equal colors under different spellings. Normalizing the spelling introduces no loss.                                                                             |
| `incomplete-theme`              | The dark head inventory is incomplete. Its apparent collapse is inconclusive. Changing only completeness in a separate test makes the loss reportable.                            |
| `restored-distinction`          | Dark hover changes from the default color to `#94B7FF`, restoring the distinction.                                                                                                |

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/theme-state-collapse-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches diagnostics one to one within each PR, including the theme,
theme file, component, both states and their source coordinates and keys,
normalized colors, diagnostic code and `static_tool` evidence ceiling. The two
seeded losses produced **2 true positives, 0 extras and 0 misses**. Precision
was 2/2 = 1.00 and recall was 2/2 = 1.00. The three clean PRs and the
inconclusive theme contributed no positive labels. Any unexpected report
would count as an extra.

Changing only the Button label from dark to light leaves the observed dark
diagnostic unmatched and the light label unmet. Scored alone, this gives
0 true positives, 1 extra and 1 miss. Substituting the default/focus pair
gives the same counts. Repeating a real observation produces one extra.

These results cover static color equality in the supplied declarations.
They establish no contrast ratio, accessibility violation or rendered visual
effect. The replay measures neither model quality nor production performance.
It uses no external services and sets no quality floor or release gate.
The companion corpus, per-agent target and CI policy remain with their owners.
