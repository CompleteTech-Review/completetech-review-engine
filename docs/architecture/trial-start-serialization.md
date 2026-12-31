# Transactional trial start serialization

`startTrialOnce` accepts a stable request identity and calls a transactional port
scoped to one customer and product and a global request identity. Inside that
transaction it reads the complete, verified history, passes it to `calculateTrialCapacityWindow`, and records a new
start only when the calculation returns `eligible`. The port must serialize
transactions sharing a customer/product scope or a request identity, enforce global
request identity uniqueness, and make history include starts recorded inside that
scope. Request lookup must see records across all scopes.

The request identity is bound to the accepted start record. A retry reads history
and the request record in the transaction, validates that the record still appears
in the history with its original scope and installation, then returns its original
start and end dates. It never writes a second start or recomputes the dates from the
retry instant, including when the retry clock is behind the accepted start. Reuse
with conflicting scope or installation details is rejected.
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
