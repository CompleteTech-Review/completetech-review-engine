# Fusion splitter to member cards roundtrip

`apps/web/test/fusion-splitter-card-roundtrip.test.tsx` exercises the public
`@ctr/core` `splitFusionResults` export and passes its returned member records
directly to `FusionMemberCards`. Inputs use synthetic values parsed by
`FindingSchema`. The test keeps membership order independent from result-envelope
order and checks two successful owners at one location, repeated locations,
zero findings, an explicit failure, and a missing response. It also rerenders the
same mounted component with changed membership and verifies removed owners and
their locations disappear. Inconsistent finding ownership and reviewed heads are
rejected by the splitter before a card render.

This is an offline contract check for the data projection and presentation
boundary. It does not call GitHub, an executor, or a production fusion workflow,
and it does not establish authorization, live response handling, or remote
integration behavior.
