# Migration generated column corpus v1

`fixtures/evaluation/generation-mode-corpus-v1/corpus.json` is a synthetic,
offline corpus for `analyzeMigrationGeneratedColumns`. It includes writable to
generated and stored to virtual changes, an explicit column rename, a pure rename,
a similarly named replacement without a rename, equal column names in separate
schemas, missing and explicit unknown mode observations, duplicate observations,
and incomplete inventories on both sides. No SQL parser or database execution is
used.

The Vitest replay requires the exact eleven case IDs. Independently authored
diagnostic labels are matched one to one by diagnostic code, full before identity,
full after identity when renamed, and both generation modes. Each emitted
diagnostic's source coordinates are compared with its case label. The test rejects
a deliberately incorrect rename target and rejects cases labeled with duplicate
observations or incomplete inventories.

Four known-mode findings were observed with no extras or misses: precision `1.00`
and recall `1.00`. Pure renames and replacements without an explicit rename are
scorable clean cases. The missing observation and explicit `unknown` mode are
reported separately as unavailable and are excluded from both metric denominators.
The duplicate-observation case and both incomplete-inventory cases are separately
reported as rejected inputs; they do not produce partial findings or enter the
metrics.

The existing analyzer and unit tests already covered writable-to-generated and
stored/virtual transitions, unknown and missing observations, schema identity,
duplicate observation rejection, and incomplete inventory rejection. This corpus
adds independent case labels and harness scoring, explicit pure rename and
unmapped replacement cases, and checks both identities of a matched rename.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/generation-mode-corpus.test.ts --maxWorkers=1
```

These measurements describe only this small synthetic fixture and deterministic
metadata comparison. They do not establish SQL behavior, live migration results,
agent quality, or a quality floor. No threshold or regression gate is set.
