# dbt source freshness comparison

`compareDbtSourceFreshness` compares caller-decoded effective freshness metadata for retained dbt sources across `base` and `head` manifest inventories. Sources are matched strictly by their qualified `unique_id` (`source.<package>.<source_name>.<table_name>`), so identically named sources in different packages are evaluated independently. Added and removed sources are ignored. Duplicate `unique_id` values, mismatched `package_name` fields, invalid `resource_type` values, and manifests exceeding 5,000 sources are rejected.

## Supported subset

- Explicit effective `warn_after` and `error_after` thresholds are compared independently.
- Fixed time units `minute` (1m), `hour` (60m), and `day` (1440m) are normalized to integer minutes using checked safe-integer arithmetic; overflow, non-positive, non-integer, and unsupported units (such as `week` or `month`) are rejected.
- Equivalent values across units (for example, `1 hour` and `60 minute`, or `1 day` and `24 hour`) produce no finding.
- Findings distinguish `threshold-removed` (explicit threshold in `base` changed to explicit `null` in `head`) from `tolerance-increased` (normalized `head` minutes greater than `base` minutes).
- Missing effective metadata (`freshness` or a threshold field omitted) or `freshness_resolved: false` produces an `unavailable-effective-freshness` diagnostic rather than reporting a threshold as removed. When only one threshold field is unavailable, the other field is still compared.

## Limitations

- All findings and diagnostics are labeled `model_inferred` and contain source identities and normalized threshold metadata only. Extra caller properties such as SQL, `raw_code`, `database`, or connection details are never included in outputs.
- This helper is internal to `@ctr/evidence`. It does not parse YAML or Jinja, resolve inheritance itself, infer organization freshness objectives, inspect data, connect to a warehouse, or run `dbt source freshness`. It cannot establish that any freshness query ran.
