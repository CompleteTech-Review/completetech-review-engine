# DataGuard integer domain corpus

The fictional v1 corpus at `fixtures/evaluation/integer-domain-corpus-v1/corpus.json`
replays `compareMigrationIntegerRanges` through the focused Vitest test
`packages/evidence/test/integer-domain-corpus.test.ts`. Expected labels were
manually derived from the signed and unsigned integer definitions: signed `n`
bit types span `-2^(n-1)` through `2^(n-1)-1`, and unsigned types span zero
through `2^n-1`. The expected endpoint values are stored as decimal strings;
the test does not call the implementation to derive them.

The corpus covers a signedness change at 64 bits, narrowing, an unsigned 32 bit
range preserved by signed 64 bit, and signed 32 bit converted to unsigned 64 bit.
It also includes two schemas with the same table and column names and a removed
column. Scoring matches schema, table, column, and both complete before and after
ranges. The 64 bit mutation changes the final maximum digit from `5` to `4`;
the scorer reports one false positive and one miss (precision 0, recall 0),
showing that the exact endpoint participates in the match beyond JavaScript's
safe integer range.

Local replay measured 4 true positives, 0 false positives and 0 misses across
the 4 complete expected observations: precision 1.0 and recall 1.0. One complete
case was clean (the unsigned 32 bit to signed 64 bit widening). One incomplete
inventory was marked inconclusive and kept separate from the clean denominator.
One malformed 24 bit input was required to throw and was also kept outside the
clean denominator. This is a local fictional fixture measurement, not an
external evaluation, quality floor or live migration result.

This result measures only the comparator's behavior for these hand-labeled
cases. It does not validate inventory extraction or predict the contents of a
real database. Establishing an agent-wide floor remains an owner and evals
integration decision.
