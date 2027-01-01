# ShipReady context split and collapse replay

This offline replay documents
[shipready-context-split-replay.test.ts](../../packages/review/test/shipready-context-split-replay.test.ts).
It passes complete synthetic check inventories through the actual ShipReady
readers and assessment functions (`assessRequiredChecksFromReaders`,
`assessRequiredChecksWithRuleRevalidation`, and
`explainShipReadyWithRequiredChecks`) while holding the binding constant
(`installationId: 71`, `repositoryId: 4201`, `baseBranch: "main"`,
`headSha: "cccc...cccc"`).

## Lifecycle sequence

One required check context (`ci/verify`) transitions through three ruleset
phases:

| Phase          | Ruleset ID(s) | Source type    | Source                  | `integrationId` |
| -------------- | ------------- | -------------- | ----------------------- | --------------- |
| `unrestricted` | `101`         | `Organization` | `example-org`           | `null`          |
| `split`        | `102`, `103`  | `Repository`   | `example-org/service-a` | `501`, `502`    |
| `collapsed`    | `101`         | `Organization` | `example-org`           | `null`          |

## Hand-labeled scenarios

| Scenario                     | Runs on `ci/verify`            | `unrestricted` (`101`) | `split` (`102` / `103`)           | `collapsed` (`101`)   |
| ---------------------------- | ------------------------------ | ---------------------- | --------------------------------- | --------------------- |
| `apps-disagree`              | `501: success`, `502: failure` | `unknown` (`unknown`)  | `passed` / `failed` (`blocked`)   | `unknown` (`unknown`) |
| `one-app-disappears`         | `501: success`                 | `passed` (`ready`)     | `passed` / `missing` (`blocked`)  | `passed` (`ready`)    |
| `both-pass`                  | `501: success`, `502: success` | `passed` (`ready`)     | `passed` / `passed` (`ready`)     | `passed` (`ready`)    |
| `unrelated-app-only-success` | `999: success`                 | `passed` (`ready`)     | `missing` / `missing` (`blocked`) | `passed` (`ready`)    |

Overall status is shown in parentheses.

## Properties checked

- **Constant head and base:** every snapshot reader call receives the exact
  same `repositoryId`, `baseBranch`, and `headSha`. The `collapsed` snapshot
  result equals the initial `unrestricted` result.
- **Reordered requirements and runs:** reversing split requirements (`[103, 102]`)
  and run arrays preserves overall status, per-requirement labels, and the
  exact `rulesetId` and `integrationId` provenance in
  `explainShipReadyWithRequiredChecks`.
- **Return to unrestricted considers all matching runs:** when `ci/verify`
  collapses back to `integrationId: null`, conflicting runs (`501: success`,
  `502: failure`, with or without unrelated `999: success`) produce `unknown` in
  every tested run order.
- **Mid-read drift fails closed:** splitting or collapsing requirements between
  the two `readRules` calls in `assessRequiredChecksWithRuleRevalidation`
  returns `{ status: 'unknown', checks: [] }`, even when both apps succeed.
- **Summary isolation:** `explainShipReadyWithRequiredChecks` validates against
  `ShipReadyCheckExplanationSchema` and leaves the passed `ShipReadySummary`
  unchanged.

## Scope and limits

- Local synthetic reader outputs only; no GitHub access, credentials, or live
  rulesets are consulted.
- No readiness policy, check assessor, provider reader, or runtime behavior is
  changed.
- This regression replay does not establish API permissions, live atomicity, or
  a production evaluation floor.
