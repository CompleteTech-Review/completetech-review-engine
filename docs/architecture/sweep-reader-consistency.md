# Open-PR sweep reader consistency

`createOpenPrSweep` selects one inventory contract for each run. A complete set
of `installationPage`, `repositoryPage` and `openHeadPage` readers selects paged
inventory, even when legacy readers are also supplied. With none of the page
readers supplied, the coordinator uses the legacy `installations` and `openHeads`
iterators. Supplying only part of the paged set fails the run before any inventory
reader or enqueue port is called. This prevents a sweep from enumerating
repositories with one reader family and heads with another, including requests
for heads without a repository binding.

Paged reads remain scoped to each requested installation and repository. Empty
pages are valid when they carry a new continuation value; an incomplete read is
reported as failed and can be retried by a later sweep. Complete paged readers
take precedence over any legacy readers present on the same ports object. The
contract is exercised offline with synthetic readers and does not establish live
GitHub pagination, production authorization or durable admission behavior. Report
fallback and durable admission are unchanged.
