# Source anchor receipt continuity

`source-anchor-receipt-continuity.test.ts` exercises receipt projection and planning
with `FixtureReviewGateway` fixtures keyed by the review prompt. Both reported calls
have identical text in separate named functions, so their v2 fingerprints distinguish
the function scopes. The second head reverses the declarations and independently
reverses the fixture's finding order.

On the first head, the planner's one inline slot yields one inline finding and one
summary finding. The test projects repeated observations of the confirmed inline
receipt, then plans the second head from that history. The receipt's source scope
remains summary-only after the declarations move; the other scope remains inline at
its new source line. This documents the existing anchor, receipt projection, and
planner behavior through offline fixtures. The fixture does not authorize or persist
live receipts and does not establish live publication behavior.
