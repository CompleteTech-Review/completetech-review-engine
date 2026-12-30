# Pinned workflow resume input consistency

`resumePinnedWorkflowNode` captures the selection fields, run and node identifiers,
admitted event, ledger records, output bindings and output map entries before it
awaits the tenant database. After the pinned workflow lookup, it checks that those
inputs have not drifted. A changed selection, ledger, event, node or output map
rejects before dispatch, so a handler cannot receive data substituted during the
lookup.

The output map is captured without invoking `copyOutput`. The dispatcher still
copies only the dependencies for a ready node. Completed nodes and nodes without
an available handler therefore remain lazy and do not copy outputs. The configured
copier must still produce independent values; a copy failure rejects before handler
invocation.

The check covers output map identity, keys and value references. Changes to the
contents of a referenced output object are isolated when `copyOutput` runs after
the lookup. The helper does not deep copy every output eagerly because doing so
would copy unused dependencies for unavailable and completed nodes.

The change does not alter database contracts, activation, or Temporal registration.
`apps/worker/test/resume-input-consistency.test.ts` uses a deferred tenant database
fixture to exercise selection drift, output map replacement, ledger mutation, and
stable completed-node replay.
