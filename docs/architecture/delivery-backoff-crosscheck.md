# Delivery backoff sweep cross-check

`delivery-backoff-crosscheck.test.ts` checks the complete sweep path against an
independent `bigint` calculation of `min(cap, base * 2^(failures - 1))`. Its
deterministic history generator creates up to 18 distinct confirmed failures,
then reverses and replays one record to verify that record order and duplicate
rows do not change the schedule. With a 137 ms base and a non-power-of-two
997 ms cap, every history is swept one millisecond before and exactly at its
due time for both Review and Planner.

The assertions include observed and accepted counts, unavailable work, claims,
and alert callbacks. They verify that three distinct failures trigger the
persistent alert condition, unresolved request identities block dispatch, and
matching delivery numbers on separate apps remain separate work. Boundary
histories verify a valid due time exactly at `Number.MAX_SAFE_INTEGER` and that
a retry time beyond it becomes unavailable without a claim or alert callback.
The harness injects all listings, histories, claims and notifications; it makes
no requests and does not change scheduling or retry policy.
