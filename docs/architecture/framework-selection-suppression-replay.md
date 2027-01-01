# Framework selection and suppression replay

`packages/evidence/test/framework-selection-suppression-replay.test.ts` is a local,
synthetic replay that connects `selectFrameworkLintRules` to
`compareFrameworkLintSuppressions`. It serializes in-file JSON-shaped fixtures and
never runs ESLint, accesses a remote corpus, or changes evaluation floors or release
gates. Run it with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/framework-selection-suppression-replay.test.ts --maxWorkers=1
```

## Replay cases

- On a fork, selection resolves the platform inventory for baseline and head. The
  baseline report contains both a platform rule and a repository-only rule, and
  both disappear from visible head results. Only the platform rule is eligible
  because its selected rule IDs are passed to both comparator snapshots. A
  repository-only suppression row and an unrelated suppression range are ignored.
- With matching repository IDs, selection resolves the repository inventory.
  Duplicate selected inventory entries and a claimed execution that disagrees
  with selection return unavailable.
- Missing head suppression inventory stays `missing_evidence`; it is not counted
  as a clean comparison.
- Matching requires exact path, tool version, rule ID and line span. The valid
  fork finding is attributed to `changed_line`. The wrong-location control scores
  as one miss and one extra. An extra justification property is absent from the
  comparison result.

The test scores exact findings one-to-one. In the labelled fork fixture it records
1 matched, 0 missed and 0 extra, for local precision 1.0 and recall 1.0. Those
numbers describe only this synthetic case. They are not an evaluation floor, a
representative estimate, or evidence about live ESLint runs. The wrong-location
control is separately scored at precision 0 and recall 0 (one extra and one miss).

## Evidence limits

The fixtures do not attest real repository identity, config contents, execution,
report provenance, suppression completeness or revision binding. A trusted caller
must supply those inputs. The comparator does not parse disable comments or
execute ESLint; it consumes the explicit suppression inventory. Existing
external evals, measured floors and release gates remain unchanged and unproven
by this replay. Owner decisions required by those evals remain open.
