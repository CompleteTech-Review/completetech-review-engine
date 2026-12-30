# Balanced context replay on synthetic fixtures

`balanced-context-corpus.test.ts` replays the committed behavioral and Markdown
change fixtures through `runBalancedWorkflowSmoke` with the versioned Balanced
example. The verification decision is supplied by each test case, so both the
standard-only and standard-then-verification graph are exercised for each fixture.

Both model turns call `executeWorkflowModelStep` with a synthetic executor. The
standard turn uses fresh context containing that fixture's base and diff and has
no transcript. When selected, verification receives only the standard turn's
exchange as its continued transcript; the test checks the encoded context and
keeps fixture exchanges case-specific. A false decision yields no verifier
request or ledger record. A rejected verifier is recorded as failed and the
selected graph prevents finish. A separately checked predecessor mismatch is
rejected before the synthetic executor runs.

The assertions compare each returned ledger replay to the graph selected by the
runner. These fixtures and exchanges are synthetic offline inputs. This test does
not establish external corpus coverage, finding quality, verifier escalation
policy, provider behavior, production readiness or owner approval.
