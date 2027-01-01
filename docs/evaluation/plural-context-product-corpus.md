# i18next context and plural product corpus v1

The [fixture](../../fixtures/evaluation/plural-context-product-corpus-v1/corpus.json)
contains nine synthetic PR snapshots for the
[offline matrix checker](../architecture/i18next-context-plural-matrix.md).
Each family requires both `owner` and `guest` crossed with the local cardinal
categories for its locale. English uses `one` and `other`. Arabic also requires
`zero`, `two`, `few` and `many`. The test builds requirements independently of
the supplied mappings. Each mapping lists the context, category and exact
resource key in that order. No category lookup or key inference is needed.

- `guest-gap` covers English and Arabic across `inbox` and `archive`. Only the
  English inbox lacks `reply_guest_other`. It still has `reply_guest_one` and
  `reply_owner_other`, so counting contexts and categories separately would
  miss the defect. `repaired` restores just that key.
- `zero-gap` drops `invite_owner_zero` from the Arabic archive while retaining
  the guest zero form. The clean `two-families` case covers both English key
  families in one namespace.
- `partial-inventory` leaves one cell unknown. `absent-namespace` leaves four
  unknown. In `unresolved` the inventory contains the key but the caller has
  supplied no mapping for that cell.
- `conflicting-keys` maps one cell to two keys. `shared-key` maps two cells to
  one key. Each produces one ambiguity. All five cases with uncertain evidence
  have status `inconclusive`.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/plural-context-product-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Each case has hand-written status and diagnostic labels. The test checks the
complete output, including resource keys when present. Within each case and
diagnostic code it matches labels once by locale, namespace, base key, context
and category. Precision is TP / (TP + FP) and recall is TP / (TP + FN).
Only the first row measures confirmed missing cells.

| Diagnostic |  TP |  FP |  FN | Precision | Recall |
| ---------- | --: | --: | --: | --------: | -----: |
| Missing    |   2 |   0 |   0 |       1.0 |    1.0 |
| Unknown    |   5 |   0 |   0 |       1.0 |    1.0 |
| Unresolved |   1 |   0 |   0 |       1.0 |    1.0 |
| Ambiguous  |   2 |   0 |   0 |       1.0 |    1.0 |

The negative control restores `reply_guest_other` and removes
`reply_owner_other` in the English inbox, keeping the labels fixed. The
checker still reports two gaps. Only the Arabic gap matches, leaving one
false positive and one miss. Precision and recall both fall to 0.5.

These local results describe synthetic `static_tool` evidence only. They do
not measure translation quality, i18next fallback, CLDR rule selection or
end-to-end LocaleGuard performance. The companion evaluation repository,
an owner-approved quality floor and a release gate remain separate work.
