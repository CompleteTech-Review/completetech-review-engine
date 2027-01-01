# Transactional trial start serialization

`startTrialOnce` accepts a stable request identity and calls a transactional port
scoped to one customer and product and a global request identity. Inside that
transaction it reads the complete, verified history, passes it to `calculateTrialCapacityWindow`, and records a new
start only when the calculation returns `eligible`. The port must serialize
transactions sharing a customer/product scope or a request identity, enforce global
request identity uniqueness, and make history include starts recorded inside that
scope. Request lookup must see records across all scopes.

The request identity is bound to the accepted start record. A retry reads and
snapshots the verified history before calling `findRequest`, snapshots the returned
request record, validates that the returned `requestId`, customer, product and
installation match the original request, and validates that the record still appears
in the captured history with its original scope, installation and fourteen-day
interval. It then returns its original start and end dates without writing a second
start or recomputing the dates from the retry instant, including when the retry clock
is behind the accepted start. Mutations to a reused history buffer during
`findRequest` cannot alter validation. Reuse with conflicting request ID, scope or
installation details is rejected.
Incomplete or unverified history, ambiguous history, and any prior customer/product
trial prevent a new start, including after cancellation, conversion, expiry or
reinstallation.

The interval remains exactly fourteen elapsed 24-hour days, with the end instant
excluded by `calculateTrialCapacityWindow`. `planCap` and usage are supplied by the
caller; this operation does not define plan limits. The tests use a serialized
in-memory port and cover competing installations, response loss after commit,
reinstall attempts, terminal and expired trials, scope isolation and the boundary.

This is an offline domain contract. A production adapter still needs durable
transactional storage, complete verified history across removed installations,
correct request identity persistence, and transaction isolation matching the port
contract. Provider calls, actual grants, schema changes, live Marketplace behavior
and countdown UI are outside this module.
