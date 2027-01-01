# Project view preservation receipt composition

`renderProjectViewPreservedReceiptComment` is an opt-in offline composition that
places `verifyDefaultViewPreservation` in front of
`renderReceiptApprovedRosterBindingComment`. A valid first-view URL observation
and matching object counts alone do not prove that other existing Project views
survived additive view creation.

## What it checks

1. Requires both `preWriteInventory` and the final receipt `inventory` to be
   present and bound to `expectedProjectId`.
2. Captures the final `inventory` reference once and passes that same snapshot
   to both `verifyDefaultViewPreservation` and
   `renderReceiptApprovedRosterBindingComment`.
3. Runs `verifyDefaultViewPreservation(preWriteInventory, finalInventory, approvedViewProposals)`
   and requires `status === 'verified'`. Any `incomplete` or `discrepancies`
   outcome withholds the receipt and reports only discrepancy kinds (never view
   settings values).
4. Delegates to `renderReceiptApprovedRosterBindingComment` with the unchanged
   receipt input so successful output matches the existing renderer byte for
   byte, while retaining all existing roster, readback, readiness, issue-number,
   Project URL, and first-view URL checks.

## Limits

This is an offline composition over caller-provided snapshots and observations.
It does not perform GitHub writes, post comments, introduce new URL rules, or
change the receipt comment format. It cannot prove that caller-supplied
inventories are complete or fresh, that `preWriteInventory` was truly captured
before writes, or that proposals were authorized; those remain caller
responsibilities.
