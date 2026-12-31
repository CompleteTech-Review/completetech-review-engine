# JourneyWise analytics rename co-emission corpus

This synthetic fixture replays `compareAnalyticsPropertyRenameCollisions` against
paired old and revised caller inventories. Each pair keeps the event names the
same. The cases cover a rename collapsing two checkout properties at one call,
an identity mapping beside that rename, two events that share property names,
and the same profile properties at separate call sites. A follow-up moves one
checkout property to another call and expects the collision to disappear.

## Labels and results

Supported collision labels are matched one to one by event, relative path, line,
destination property, and the sorted source-property set. This means a wrong
event, location, or destination is a spurious label and the unmatched expected
label is also a miss. Fixture totals are **3 true positives, 0 false positives,
and 0 misses**: precision **1.0**, recall **1.0**. The deliberate missing-label
and changed-line checks each produce a miss; the changed line also produces a
spurious label, so the test verifies the scoring rejects both errors.

Missing and contradictory mappings are scored separately from supported
collisions. Their diagnostic identities include the event and source property,
plus path and line for a missing mapping. The fixture has **3 diagnostic true
positives, 0 false positives, and 0 misses** (precision and recall **1.0**).
Those cases remain inconclusive, and no collision is credited when the mapping
is unsupported.

## Local execution

From the repository root, with Node 24 and pnpm installed:

```bash
. ~/tools/env
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/analytics-rename-coemission-corpus.test.ts --maxWorkers=1
pnpm exec prettier --check fixtures/evaluation/analytics-rename-coemission-corpus-v1/corpus.json packages/evidence/test/analytics-rename-coemission-corpus.test.ts docs/evaluation/analytics-rename-coemission-corpus.md
pnpm --filter @ctr/evidence lint
pnpm --filter @ctr/evidence typecheck
```

The replay reads only the listed JSON fixture and calls the offline comparator.
It does not execute browser code, emit analytics, or connect to external
corpora. Precision and recall describe this fixture only. The fixture does not
set production thresholds, establish real extraction completeness or branch
exclusivity, or change analyzer behavior.
