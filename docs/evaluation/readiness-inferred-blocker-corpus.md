# Inferred blocker readiness corpus

The [version 1 fixture](../../fixtures/evaluation/readiness-inferred-blocker-v1.json)
is independently authored synthetic policy evidence for the existing readiness
replay. It covers pass, advisory, block, inconclusive and fail-closed classes. Its
paired blocker cases keep all other inputs equal while comparing `model_inferred`
and `static_tool` evidence under comment-only and state-driven preview policies. The inferred `approved_with_notes` cases remain COMMENT
previews, while the static blocking case previews REQUEST_CHANGES under state-driven
policy. The disputed/incomplete case confirms that an inferred finding and weak consensus
do not clear a missing required specialist.

Expected workflow state, check conclusion, planned event, completion, blocking and
human-review fields are literal values selected from the current evidence and
required-work policy. `parseReadinessCorpus` validates the closed fixture shape;
`runReadinessEvaluation` calls the real offline `runMockReview` pipeline and dry-run
composer. The test requires every case to match all six fields and mutates one
expectation to prove that the strict floor fails.

From the repository root, run the targeted test and local replay:

```sh
pnpm --filter @ctr/evaluation exec vitest run test/readiness-inferred-blocker-corpus.test.ts --maxWorkers=1
pnpm exec turbo run build --filter=@ctr/evaluation... --concurrency=1
node packages/evaluation/dist/readiness-cli.js fixtures/evaluation/readiness-inferred-blocker-v1.json
```

The replay is offline and synthetic. It establishes policy behavior for these
hand-authored cases only. `actualWrites` is zero; a state-driven APPROVE is only a
preview plan and does not change accepted ADR 0003 or establish publication
capability. `modelQuality` is `not_measured`; this corpus supplies no model
inference, precision or recall evidence, live GitHub publication evidence, or
production readiness result.
