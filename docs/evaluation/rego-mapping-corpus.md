# TrustKeeper Rego mapping corpus v1

The fictional cases in `fixtures/evaluation/rego-mapping-corpus-v1/corpus.json`
replay `bridgeRegoDecisionObservations` before its existing
`mapPolicyControlEvidence` control mapper. Each case supplies an explicit policy
bundle revision, standard revision, rule inventory, mapping table and normalized
decisions. The expected coverage and violation associations are authored in the
corpus separately from the replay output.

The exact required cases exercise clear, violating, undefined, failed,
conflicting and missing rule outcomes. The mixed case includes two attributable
violations, one of which has no matching mapping. Conflicting and unavailable
rules do not create control associations. The stale mapping case uses a mapping
from `2026.12.1-sim.1` against inventory revision `2026.12.1-sim.2` and remains
unmapped; the corrected case maps the same fictional rule with the matching
`2026.12.1-sim.2` mapping and decision context.

The Vitest replay matches coverage by rule ID and status, and independently
matches attributable violation observations one to one by rule ID, normalized
location, mapping status and control IDs. A wrong control label fails as both a
false positive and a miss. Precision and recall use explicit denominators and
return `null` for a zero denominator. Corpus v1 results:

- Rule coverage: 9 true positives, 0 false positives, 0 misses; precision `9/9`
  (1), recall `9/9` (1).
- Violation associations: 4 true positives, 0 false positives, 0 misses;
  precision `4/4` (1), recall `4/4` (1).
- Unavailable coverage: 4 cases: one conflicting, one failed, one missing and
  one undefined. They remain separate from clear rules and attributable
  violation associations.

All bridge results retain the `model_inferred` evidence ceiling with
`{ source: 'model', tier: 0 }`. This is an offline test of normalized decision
records and fictional mappings. It does not execute policies, interpret Rego,
make compliance judgments, establish a quality floor or set CI policy.

Run the replay from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/rego-mapping-corpus.test.ts --maxWorkers=1
```
