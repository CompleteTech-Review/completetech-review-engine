# JourneyWise recovery replay v1

Replay with `pnpm --filter @ctr/evidence exec vitest run test/journey-retry-corpus.test.ts`.
The test loads every case in `corpus.json` and runs `compareJourneyRecoveryPaths`
against its previous and head revisions. Expected labels are fixture data, kept
separate from the computed findings.

The seeded checkout case removes a definite retry route while an alternate route
still reaches success. The account case removes a conditional return route in a
different flow that reuses the checkout state IDs. The cycle case retains a valid
exit and produces no loss; its incomplete follow-up is reported as unscored. The
corrected case restores the checkout retry route, and clean changes cover unrelated
state additions.

These are synthetic, caller-normalized flow snapshots. Findings are
`model_inferred`; the replay does not establish runtime behavior, completeness of
normalization, user impact, or an approved evaluation floor. Only the repository
owner can set that floor or change the external evaluation gate.
