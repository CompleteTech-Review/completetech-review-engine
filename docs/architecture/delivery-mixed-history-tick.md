# Mixed delivery histories in a scheduled tick

`apps/worker/test/delivery-mixed-history-tick.test.ts` runs `startDeliverySchedule`
with a fake clock at five minute intervals and in memory listings, histories, and
callbacks. Each app lists the same five unsuccessful delivery IDs in both tested
orders. Its histories are independent even where the numeric IDs match.

The first tick includes an overdue retry, a retry that is still waiting, an
unresolved request, a delivery with three confirmed failures followed by a
confirmed success, and a history read that rejects. The rejecting read does not
stop processing later IDs or the other app. The next tick changes only the
pending and unreadable histories; it verifies the retry claims and repeated alert
conditions again. Both ticks assert the four per-app metric values, and the test
stops and drains the schedule.

Observed failures count distinct unsuccessful deliveries in the bounded listing.
Confirmed failures count distinct `failed` attempts in a successfully read
history and determine retry timing and alert thresholds. Therefore a listed
delivery whose history confirms success still contributes one observed failure,
but it is not redriven. A rejected history contributes an observed failure and
unavailable work, while its confirmed failure count is unknown. These offline
checks do not establish behavior of GitHub, durable claims, alert delivery, or a
live metrics exporter; retry policy is unchanged.
