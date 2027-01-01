# Stored full suite readback

`storedSuiteReadback` connects the evaluation store's `read` method to
`fullSuiteResults` for offline nightly and pre-release reporting. The caller supplies
one trusted tenant ID, an independently chosen expected slot matrix, a bounded roster
of run IDs with trusted recorded-reference configurations, the store read method, and
an `OwnerNotifier`. The adapter reads each roster entry under that tenant and passes
terminal receipts to the existing report builder.

The store returns `undefined` for an absent or still-running run; such a run contributes
no receipt, so an expected slot without a terminal receipt is reported as missing.
A thrown read error rejects the call and is not treated as a successful empty lookup.
The adapter also rejects a receipt whose `runId` differs from the requested ID before
grouping it. Readbacks are sequential and limited to 10,000 run IDs. The caller remains
responsible for tenant trust, roster selection, and authenticating expected
configurations. The expected matrix does not derive from the roster or store results.

Example using the existing store boundary:

```ts
const store = openEvaluationStore(database);
const result = await storedSuiteReadback({
  tenantId, // trusted tenant selected by the caller
  runKind: 'nightly',
  expected: trustedExpectedSlots,
  runs: trustedRunRoster,
  read: store.read,
  notifier,
});
```

The report retains `fullSuiteResults` behavior for exact replays, duplicate slots,
unexpected receipts, unfinished outcomes, grouped metrics, and deterministic
notification identity. A failed notification is represented separately from report
status. Scheduling, matrix selection, provider execution, and external message
delivery remain outside this local reporting boundary.
