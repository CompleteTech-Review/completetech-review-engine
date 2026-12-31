# Per-agent check numeric ID collision handling

`planAgentCheckResume` indexes observed inventory entries by external ID and records
every completed-specialist owner for each valid numeric check ID across both
`inventory` and `priorConfirmations` before classifying any specialist.

Because classification runs after indexing completes, a numeric check ID claimed by
more than one completed specialist marks every conflicting owner unresolved regardless
of input order. This covers inventory-only collisions, cross-source collisions
between a prior confirmation and an inventory record, and prior-only collisions when
the inventory is empty.

## Distinguishing uncertain work from safe creates

Callers consume the three disjoint arrays returned by `planAgentCheckResume`:

- `confirmedAgentIds`: completed specialists with uniquely owned, matching prior
  and/or remote check evidence. Matching prior and remote records for the same
  specialist remain confirmed. Do not recreate these checks.
- `unresolvedAgentIds`: uncertain work that must not be retried or passed to
  `createPerAgentChecks`. This includes specialists involved in a numeric check ID
  collision, duplicate or mismatched evidence, or an unconfirmed uncertain send.
- `remainingSpecialists`: the safe create remainder. Only completed specialists with
  no prior confirmation, no matching inventory entry, no uncertain send, and no numeric
  ID collision appear here and may be passed to `createPerAgentChecks`.

When `enabled` is not `true`, all three arrays remain empty. Non-completed statuses
(`skipped`, `failed`, `missing`) are never added to any output array.

## Scope

Offline tests cover inventory-only, cross-source, and prior-only collisions,
reversed input order, unaffected third-specialist creation through a recording writer,
matching prior/remote evidence for the same specialist, and disabled behavior. No live
GitHub reconciliation is performed and the shared client is unchanged.
