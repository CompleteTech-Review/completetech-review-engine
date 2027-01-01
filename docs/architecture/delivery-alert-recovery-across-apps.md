# Delivery alert recovery across apps

## Replay inputs

The worker schedule runs against two app listings that each contain delivery `8401`.
Review starts with two confirmed failures and no outstanding request, so its retry is
eligible at minute 5. Planner starts with one confirmed failure and an outstanding
request, so it cannot retry. Review also lists delivery `8402`, whose confirmed
history contains a failure followed by success. The histories and outstanding
request IDs live outside the scheduler instance and are retained when it is stopped
and rebuilt.

At minute 5, the schedule accepts review's retry and records planner as unavailable.
At minute 10, review has three confirmed failures and reaches the alert threshold.
Its notification callback is held open while two more interval callbacks fire; the
scheduler skips those busy ticks. The callback then rejects. The alert condition
still counts in that sweep, and the callback rejection does not interrupt the other
work. The scheduler is drained and rebuilt with the same retained state.

At minute 15, planner's history is updated to three confirmed failures and its
outstanding request is cleared. Planner reaches the alert boundary on this tick.
Review remains above threshold as well, so its failed notification is tried again
after the rebuild. Review's retry is now eligible. The sink acknowledges both
notifications and the schedule accepts one retry for each app.

## Expected observations

| Tick   | Review: observed / accepted / alert / unavailable | Planner: observed / accepted / alert / unavailable | Alert handoff                                         |
| ------ | ------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------- |
| 5 min  | 2 / 1 / 0 / 0                                     | 1 / 0 / 0 / 1                                      | none                                                  |
| 10 min | 2 / 0 / 1 / 1                                     | 1 / 0 / 0 / 1                                      | review attempted; sink rejects                        |
| 15 min | 2 / 1 / 1 / 0                                     | 1 / 1 / 1 / 0                                      | review retried and acknowledged; planner acknowledged |

Delivery `8402` remains present in review's listing but its successful confirmed
attempt suppresses redrive and alerting. The shared numeric delivery ID remains two
separate identities because both attempts and alerts include the app. The replay
records three alert attempts and two acknowledgements: exported alert counts reflect
qualifying conditions, not successful notification sends. Accepted redrive requests
are also distinct from confirmed attempts; the replay leaves the accepted request
IDs outstanding until a later confirmation.

## Offline proof limits

The focused Vitest replay uses an injected clock, in-memory histories, a local alert
sink and a local metrics recorder. It proves scheduler behavior across these
controlled inputs, including drain/rebuild and a skipped busy tick. It does not
verify a live GitHub delivery API, durable storage across process or host failure,
or delivery and acknowledgement guarantees of an external alert service. Durable
cross-sweep alert suppression remains the sink consumer's responsibility.
