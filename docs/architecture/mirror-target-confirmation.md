# Mirror target confirmation on readback

`scripts/reconciler_mirror_readback.py` requires every injected readback
response in `reconcile_dependent` to independently identify the target of the
scoped operation before recording a change or returning a verified receipt.
Checking only `complete: True` and matching labels or field values is not
enough, because another issue or Project item can carry the same value.

## Readback port contract

`MirrorReadbackPorts.readback(op)` must return a mapping with `complete: True`
and the independently observed identity for the operation:

- **Label operations (`kind == "labels"`):** `org`, `repo`, and `issue`
  (positive integer, excluding booleans) matching the scoped operation, plus
  `labels` as a list of unique non-empty strings.
- **Field operations (`kind == "field"`):** `project_id`, `project_number`
  (positive integer, excluding booleans), and `project_item_id` matching the
  scoped operation, plus a `fields` mapping containing the written field name
  with its observed string value.

When optional corroborating identity keys (`key`, `org`, `repo`, `issue`,
`number`, `project_id`, `project_number`, `project_item_id`, `project_title`,
or a nested `target` mapping) are present on the response, they must also agree
with the scoped operation.

## Fail-closed outcomes

Any confirmation failure stops subsequent writes in the sequence and returns
`status: "unresolved"` with `receipt: None`:

- `readback_uncertain`: readback raised an exception, was not a mapping, lacked
  `complete: True`, omitted required identity fields, carried invalid identity
  types, returned malformed labels (non-list, non-string, blank, or duplicate
  entries), omitted or returned a non-string field value, set
  `ambiguous: True`, or included multi-item envelope keys (`items`, `issues`,
  `results`, `matches`) or a non-mapping `target`.
- `readback_target_mismatch`: an observed required or corroborating identifier
  (including inside a nested `target` mapping) belonged to a different target
  than the scoped operation, even when the value matched.
- `readback_mismatch`: the target matched, but the observed label set or field
  value did not equal the expected post-write state.

## Multi-operation stop and retry

Operations run sequentially (labels, then allowed Project fields). If the
first operation is confirmed and the second readback belongs to a different
Project item or issue with the same value, remaining field writes do not run
and no receipt is returned. A fresh retry against updated observations computes
only the remaining diff and converges without repeating the already-applied
change.

## Preserved guarantees and limits

Recognized human `Status` values, unrecognized human `Status` refusal, the
`ALLOWED_FIELDS` allowlist, `evaluate_write_scope` enforcement, and bounded
receipt text/change limits are unchanged.

This remains an offline adapter over caller-supplied observations and injected
ports. It does not perform GitHub API calls or establish live Project v2
authority, freshness, or atomicity.
