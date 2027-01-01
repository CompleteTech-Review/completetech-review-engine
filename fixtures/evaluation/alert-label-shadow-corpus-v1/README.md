# Alert label shadow corpus v1

Versioned synthetic evaluation fixtures for replaying Prometheus alert routing-label edits and override provenance through `comparePrometheusAlertLabelOverrides`. No Prometheus server or Alertmanager configuration is executed.

## Fixture layout

- `corpus.json`: version `1` dataset containing independently authored `before` and `after` alert inventories, `routingKeys`, `redactedTokens` (values that must not appear in serialized validator output), and independent `expected` labels.

## Label schema

Each case carries an `expected` object with an `outcome` field:

- `outcome: "determinate"`
  - `validatorVersion`: exact expected validator version (`"1.0.0"`).
  - `status`: `"complete"`.
  - `truncated`: `false`.
  - `changes`: exact ordered list of expected diagnostics sorted by `[file, group, alert, label, code]`. An empty array (`[]`) means a clean comparison with neither effective routing changes nor shadowed group edits.
  - Each change specifies:
    - `code`: `"routing-change"` (effective routing change) or `"shadowed-group-change"` (group label edit masked by a local alert override; never counted as an effective routing regression).
    - `file`, `group`, `alert`, `label`.
    - `beforeWinner` and `afterWinner`: exact winner provenance (`level`, `file`, `group`, optional `alert`, and declaration `location: { line, column }`).
    - `groupBefore` and `groupAfter` (for `shadowed-group-change`): exact group declaration provenance (`level: "group"`, `file`, `group`, and `location: { line, column }`).
- `outcome: "unknown"`
  - `validatorVersion`: `"1.0.0"`.
  - `status`: `"inconclusive"`.
  - `truncated`: `false`.
  - `changes`: `[]`.
  - Unknown cases are accounted for separately from determinate cases and are never treated as a clean comparison.

## Cases

| Case ID | Outcome | Purpose |
| --- | --- | --- |
| `shared-group-label-sibling-outcomes` | `determinate` | Shared group label edited in one revision with three sibling alerts: inherit (`routing-change`), keep local override (`shadowed-group-change`), and remove override (`routing-change`) |
| `new-override-preserves-effective-value` | `determinate` | New local override preserving the old effective value while the group label changes (`shadowed-group-change`) |
| `same-group-name-different-files` | `determinate` | Identical group and alert names in different files; only the edited file reports `routing-change` |
| `clean-equal-level-transfer` | `determinate` | Clean negative: removing a redundant override equal to the unchanged group label |
| `dynamic-shadowed-group-declaration` | `determinate` | Dynamic group label masked by a static alert override (`shadowed-group-change`, template redacted) |
| `dynamic-winning-declaration` | `unknown` | Dynamic winning alert template (`inconclusive`, template redacted) |
| `incomplete-before-inventory` | `unknown` | Incomplete `before` inventory distinguished from a clean comparison |
| `incomplete-after-group` | `unknown` | Incomplete `after` group declaration distinguished from a clean comparison |

## Scoring

The replay test executes every case through `comparePrometheusAlertLabelOverrides`, asserts exact validator output, winner provenance locations, input immutability, and absence of `redactedTokens` in serialized output. It scores:

- all determinate diagnostics (`routing-change` and `shadowed-group-change`) by exact tuple,
- effective routing regressions (`routing-change`) separately so shadowed edits never count as routing regressions,
- unknown cases separately from determinate cases.

It also verifies that a missed routing change reduces recall and that a spurious or misclassified routing change (such as counting a `shadowed-group-change` as a `routing-change`) reduces precision.

## Local Vitest command

From the repository root (with one worker):

```bash
pnpm --filter @ctr/evidence exec vitest run test/alert-label-shadow-corpus.test.ts --maxWorkers 1
```
