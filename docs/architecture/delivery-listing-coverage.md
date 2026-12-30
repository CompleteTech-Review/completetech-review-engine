# Delivery listing coverage

`observeDeliveriesWithCompleteness` is an opt-in worker path for the internal
GitHub delivery listing reader. Its typed reader returns `{ deliveries,
complete }`, preserving the client's distinction between a complete bounded read
and one truncated after its page limit. The existing array reader API continues
to work and reports successful reads as `ok` because its return type carries no
coverage information.

Each app is read sequentially and gets an independent result: `ok`, `truncated`
or `failed`. Every validated row from a successful read is observed and submitted
to the same sequential sink path, including rows in a truncated listing and
duplicate delivery IDs. Sink failures remain counted per row; they do not change
listing coverage or suppress later writes. The sink receives a copy so mutation
cannot change the reported unsuccessful observations.

These are read and write outcomes for returned rows. An empty complete list does
not establish health, and omitted rows do not imply attempts or success. A
rejected client read contributes no partial rows. No persistence, retry decision,
tenant mapping or live GitHub access is added here.
