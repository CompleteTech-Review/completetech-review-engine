# Prometheus `keep_firing_for` interval comparison

`compareAlertKeepFiringLoss` compares the explicit `keep_firing_for` interval of
retained Prometheus alerts across two complete, caller-normalized rule
inventories. It reuses the `ruleset`, `group`, `kind`, `name`, `file` and `line`
identities from `prometheus-alert-loss`. Recording rules and disappeared alerts
are ignored; only alerts present in both `base` and `head` are compared.

## Supported duration subset

Fixed durations follow Prometheus descending unit order with integer values and
no whitespace: `0`, or a non-empty sequence of `<digits>y`, `<digits>w`,
`<digits>d`, `<digits>h`, `<digits>m`, `<digits>s`, and `<digits>ms` (at most 64
characters). Unit conversions use fixed factors: `1s = 1000ms`, `1m = 60s`,
`1h = 60m`, `1d = 24h`, `1w = 7d`, and `1y = 365d`. Arithmetic uses `BigInt` and
rejects any value above `Number.MAX_SAFE_INTEGER` milliseconds to prevent
overflow or floating-point rounding. Equivalent units (for example `1m30s` and
`90s`) normalize to the same millisecond count and produce no change.

Negative values, decimals, duplicate or out-of-order units, unknown units (such
as `mo`, `us`, `ns`), empty strings, and overflowing durations are rejected as
`invalid normalized input`.

## Distinctions and output

- Changes to the optional initial `forDuration` field are validated for syntax
  and bounds but never reported as `keep_firing_for` changes.
- Known omission (`status: 'omitted'`) is distinct from incomplete observations
  (`status: 'unknown'` or an omitted `keepFiringFor` field on an alert).
- Shortened (`currentDurationMs < previousDurationMs`) and removed
  (`fixed` to `omitted`) intervals are reported deterministically with sorted
  `previousLocations` and `currentLocations` and `policyDecision:
'not_evaluated'`.
- Multiple declarations sharing the same `(ruleset, group, alert)` identity are
  compared when all declarations on each side agree, and placed in `unresolved`
  with `reason: 'ambiguous-multiple-declarations'` when they conflict.
- Omitted or `parse_failed` inventories return `status: 'incomplete'` with the
  unavailable snapshot names and no changes or unresolved entries.
- Input order does not affect output. Complete inventories are bounded to 10,000
  declarations; identifier and file path limits match `prometheus-alert-loss`.

## Evidence ceiling and limitations

The evidence ceiling is `static_tool`. This internal helper consumes
caller-normalized observations only: it does not run Prometheus queries, execute
or parse rule files, evaluate expressions, verify inventory authenticity, or
decide whether a shorter `keep_firing_for` duration violates policy.
