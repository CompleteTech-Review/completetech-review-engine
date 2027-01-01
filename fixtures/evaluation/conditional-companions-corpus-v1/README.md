# Conditional companion corpus v1

This synthetic, versioned corpus evaluates `compareModelRequiredDependencies` on
retained inline object schemas. Each case supplies before and after schema
outputs plus an independent expected label. A finding records the complete
property path as path segments (so `billing.info` differs from
`billing` → `info`), its trigger, companion, and direction (`added` or
`removed`). Labels also state the expected result status and evidence level.

Determinate cases contribute their expected and actual findings to corpus-level
precision and recall. Inconclusive cases are reported separately and excluded
from those metrics; their labels require the single inconclusive result with no
partial findings. Every replay also compares the exact result to its label, so
both a missed positive and a spurious finding fail the test.

Run locally from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/conditional-companions-corpus.test.ts --maxWorkers=1
```

The corpus is an offline synthetic evaluation. It makes no provider requests,
expands schemas, runs external evaluation repositories, or changes execution or
release thresholds.
