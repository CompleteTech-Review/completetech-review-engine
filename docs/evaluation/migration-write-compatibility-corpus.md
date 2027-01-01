# Migration write compatibility corpus v1

This synthetic replay measures the existing `analyzeMigrationDefaultLoss` and
`analyzeMigrationGeneratedColumns` helpers together on schema revisions that can
change ordinary insert behavior. Expected labels were authored from the fixture's
explicit before and after metadata, independently of either detector. Matching
requires the exact schema, table, column, diagnostic code and transition values;
each observed diagnostic consumes at most one expected label within its case.

The four cases cover a required field losing its default while a different field
becomes stored generated in the same revision, a same-named field in another schema,
a retained default, virtual-to-stored generation, a stored-to-ordinary reversal,
and unresolved after-default evidence. The combined case confirms attribution stays
separate when one synthetic migration source is supplied to both findings. Unchanged
same-schema controls and the reversal produce no finding. The unresolved default
observation is reported as `default-loss-inconclusive` and tracked as unavailable
evidence outside clean precision and recall denominators.

## Measured results

The three scored observations (one `default-lost`, one `became-generated`, and one
`generated-storage-changed`) matched all three independent labels. There were no
extras or misses: precision is 3/3 (1.00) and recall is 3/3 (1.00). The unresolved
default case contributes one unavailable evidence outcome and no scored label. The
clean controls are the unchanged audit schema field, retained default, and reversal;
they contribute no positive label or denominator.

Perturbing the generated-column label in the replay changes the transition code.
The exact one-to-one scorer then reports one extra and one miss, with precision 0/1
and recall 0/1.

## Local rerun

From the repository root, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/migration-write-compatibility-corpus.test.ts --maxWorkers=1
```

This evaluates caller-normalized metadata only. It does not parse or execute SQL,
inspect row contents, run a database migration, establish DataGuard runtime
integration, or measure model quality. Both helpers retain their `static_tool`
maximum evidence level; the synthetic fixture and replay do not raise that ceiling.
