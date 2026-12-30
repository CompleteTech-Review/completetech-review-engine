# Published feedback replay evaluation

`published-feedback-replay.test.ts` joins the GitHub feedback mappers with
`scoreFeedbackPrecisionPublicationCohorts` using the synthetic publication data in
`fixtures/evaluation/published-feedback-v1.json`. The two runs and their findings
become public at different instants. The evaluation checks exact accepted, rejected
and undetermined finding counts per agent at every boundary, including the interval
where the early findings are visible but have no eligible verdict yet.

The mapped events cover a thread resolution and reopen, positive and negative
reactions, and a dismissed review. Review dismissal maps to the contract's neutral
`override` kind and does not affect precision. The test also supplies a command
`dismiss` signal under the core contract; it is a rejected verdict. Reversed delivery
order and identical replay keys must preserve results. A signal whose run disagrees
with its finding is rejected even before that finding is published.

Run this offline from the repository root after installing the locked dependencies:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/published-feedback-replay.test.ts
```

All event and publication times are fixed synthetic timestamps. This evaluation does
not collect GitHub data or authenticate publication observations; runtime capture and
trusted publication history remain caller responsibilities.
