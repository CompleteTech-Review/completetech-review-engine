# TrustKeeper synthetic baseline corpus v1

The five fictional cases in
`packages/evidence/test/fixtures/evaluation/trust-keeper-baseline-v1/corpus.json`
replay `mapPolicyControlEvidence` against fictional versioned rule tables and
normalized observations. All bundle names, standard revisions, rule IDs, control
IDs and repository-relative paths are synthetic. Expected results are
hand-labeled from the scenarios independently of the implementation. Keep case
IDs and label meanings stable within version 1; create a new corpus version for
incompatible changes.

Cases cover:

- `clean-empty-observations`: empty observation list against a populated mapping
  table (0 expected observations).
- `two-locations-one-rule`: two distinct repository-relative locations triggering
  `authz.tenant_scope_missing`, both mapping to `CTRL-4.1.1` and `CTRL-4.2.1`
  (2 expected `mapped` observations).
- `unambiguous-mapping`: duplicate entries for `authz.session_idle_limit` with
  identical control sets in different order remain an unambiguous `mapped`
  association to `CTRL-3.2.2` and `CTRL-3.3.1` (1 expected `mapped`
  observation).
- `competing-entries`: conflicting entries for `authz.admin_bypass_guard` under
  the same revisions remain `ambiguous` with an empty `controlIds` list
  (1 expected `ambiguous` observation).
- `stale-bundle-revision`: `authz.token_audience_check` mapped only under
  `2026.05.0+sim.1` remains `unmapped` when evaluated against
  `2026.05.0+sim.2` (1 expected `unmapped` observation).

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/trust-keeper-baseline-corpus.test.ts --maxWorkers=1
```

The replay requires all five unique case IDs, asserts that top-level and
per-observation results remain `model_inferred` with `{ source: 'model', tier: 0 }`,
and checks that serialized outputs contain no compliance-verdict wording.
Observations are scored one to one by rule ID, location, status, control IDs and
evidence level; repeated actual observations cannot consume a label twice.
Precision and recall are reported with explicit denominators
(`precisionDenominator = TP + FP`, `recallDenominator = TP + misses`), returning
`null` when a denominator is zero. A changed control label yields one false
positive and one miss (`precision: 0.5`, `recall: 0.5` on the 2-observation
`two-locations-one-rule` case) and fails the score assertion.

Measured scores on corpus v1:

- `mapped`: 3 true positives, 0 false positives, 0 misses, precision `3/3` (1),
  recall `3/3` (1).
- `unmapped`: 1 true positive, 0 false positives, 0 misses, precision `1/1` (1),
  recall `1/1` (1).
- `ambiguous`: 1 true positive, 0 false positives, 0 misses, precision `1/1` (1),
  recall `1/1` (1).

This measures only the offline `mapPolicyControlEvidence` helper on synthetic
normalized inputs. It does not execute OPA/Rego or Presidio, run the TrustKeeper
specialist or a model, evaluate live services or GitHub pull requests, verify
policy bundle signatures, or establish a quality floor or CI regression gate.
Companion evaluation repository cases, real Tier 0 policy runs, and owner
decisions on the TrustKeeper evaluation floor and regression gate remain open.
