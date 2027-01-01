# LocaleGuard translation cycle corpus v1

Replay this offline corpus with `pnpm --filter @ctr/evidence exec vitest run test/translation-cycle-corpus.test.ts`.
Each JSON file is one versioned graph snapshot. Its `expected` field contains
independent cycle component labels, while the test computes analyzer results
from `input`; labels do not supply computed witnesses or analyzer output.

The seeded snapshot includes a cross-namespace loop, a self-reference, and an
acyclic diamond in English. French repeats those key shapes, but its references
terminate without cycles. The corrected snapshot redirects one loop reference
to a terminating key. Two separate clean snapshots model independent changes.

The test checks fully scoped locale, namespace, and key-path membership, verifies
that every witness step is an input edge, and compares results after reversing
key and edge order. It reports exact-match precision, recall, and unscored cases;
missing or repeated case IDs fail the replay. A deliberately perturbed label
proves that the scorer detects incorrect expected data.

These local synthetic graphs establish deterministic regression behavior for the
supplied static input contract only. They do not replay external evaluations,
measure an approved floor, model i18next fallback or loading semantics, or alter
the external evaluation gate. An owner-recorded quality target and its external
evaluation evidence remain open.
