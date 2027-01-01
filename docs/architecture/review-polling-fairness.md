# Review polling fairness

Each tenant dashboard cycle runs at most three review requests after its opening
session check and before its closing session check. When at least a full batch of
registrations arrived since the previous cycle and loaded panels are waiting, the
scheduler selects one panel for a first read and fills the other available turns
from the oldest attempted panels. It fills any remaining capacity from either
group. In other cycles, it gives first reads priority and then uses remaining turns
for loaded panels. Selected panels move to the end of their rotation, so continuing
arrivals cannot consume every request slot and starve already expanded panels,
while new panels continue to receive first reads.

A failed request marks only that panel for an isolated retry. A rate limit or
service refusal still applies the shared Retry-After delay and preserves the
three-request cap. Closing a panel cancels its request; reopening the same ID
creates a fresh registration. Results are shown only after the closing session
check passes, and stopping the refresher aborts in-flight work.

The fake timer coverage in `apps/web/test/review-polling-fairness.test.ts` adds a
full batch of registrations on every cycle and checks that an existing panel
refreshes while new panels progress. It also covers isolated refusal, reopen under
the same ID, a failed closing session check and stop during a load. This verifies
local scheduler behavior; cross-tab pacing remains covered by the existing polling
suite and makes no claim about live GitHub requests.
