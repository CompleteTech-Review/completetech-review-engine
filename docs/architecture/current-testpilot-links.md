# TestPilot current-head check links

`assembleCurrentTestpilotLinks` in `apps/worker/src/current-testpilot-links.ts`
combines current-head evidence from
`assembleCurrentTestpilotHeadEvidence` with independently collected test-to-check
links from an injected reader. The reader receives the pinned installation,
repository, pull request number, and head SHA. Attribution joins explicit test
IDs to check run IDs and app IDs; check display names and conclusions never
create a link.

The existing current-head wrapper brackets evidence collection with two PR
identity and head observations. After the asynchronous link read, this helper
performs another observation before returning attribution. A changed head or PR
identity withholds the combined result, and an unavailable final observation
also withholds it. Initially withheld evidence does not invoke the link reader.
If only link collection fails, coverage and check inventory remain available
while `checkAttribution` is unavailable. If check inventory is missing, coverage
is likewise preserved and no check conclusion is invented. Every outcome stays
at `model_inferred`.

## Freshness window

The final observation narrows the additional window introduced by link
collection, but it is not an atomic snapshot. A push can occur after that read
and before a caller acts, or move away and back between observations. Callers
that publish comments, update check status, or make merge decisions must verify
the live binding at the point of that side effect.

The focused offline test uses deferred promises and local fixtures to cover a
push during the link read, a changed PR with the same SHA, stale link binding,
same-name checks from different apps, missing check inventory, and a successful
join. It does not use live clients or execute tests from evidence.
