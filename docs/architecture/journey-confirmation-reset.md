# Journey confirmation reset

`compareJourneyConfirmationReset` checks whether a revision lets a journey succeed
after a user changes a confirmed choice and performs a dependent action without
confirming again. It uses the same normalized `before` and `after` graphs as
[confirmation bypass](journey-confirmation-bypass.md). That helper still handles
skipped confirmations and actions performed before the first confirmation.

For example, a caller can supply `prerequisiteAction: 'confirm'`,
`invalidatingActions: ['change-address', 'select-plan']` and
`dependentAction: 'pay'`. A successful route through `confirm → select-plan → pay`
uses a stale confirmation. Inserting another `confirm` before `pay` refreshes it.
An unlisted action such as `change-address-note` leaves confirmation unchanged.

## Comparison

Each start begins unconfirmed. An invalidating action only makes a prior
confirmation stale. Further invalidations keep it stale. Once the dependent
action uses a stale confirmation, later confirmation cannot undo that use.
The walk stops at the first declared success or cancellation. Cancellation
takes precedence even if the state is also listed as successful.

A `stale-confirmation` diagnostic means the same flow, start and success had
no successful stale use in the previous graph. A safe alternative does not
suppress the diagnostic. A different route to an already affected endpoint
from the same start does not produce another finding.

Each breadth-first search visits a state at most once per confirmation phase.
The witness contains the shortest path of normalized transitions from start
through success. Ties follow action then destination in UTF-16 code unit order.
Diagnostics are ordered by flow, start and success. Duplicate edges and
duplicate invalidating actions collapse. Extra transition fields are omitted.

## Limits

- One rule applies independently to every flow in the input. Supply separate
  comparisons when action meanings differ. Callers own the action identities,
  flow and state mapping, completeness and binding to revisions.
- Supply 1 to 64 invalidating action entries. The three action roles must be
  disjoint. Labels match exactly and must be trimmed, nonempty and at most
  128 UTF-16 code units, with no ASCII control characters.
- Each graph accepts up to 5,000 edges and 2,000 state references per list
  of starts, successes or optional cancellations. Repeated references within
  one list are invalid. Malformed or oversized inputs throw before comparison.
- Incomplete graphs or more than 100,000 combined edge examinations and
  witness steps across both revisions yield one `inconclusive` diagnostic.
  No partial findings survive.
- This internal `@ctr/evidence` helper runs offline. All results are
  `model_inferred`. A witness describes a possible route in the supplied
  graph. It provides no evidence of browser, sandbox or user activity.
