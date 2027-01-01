# Invalid delivery listing isolation

`observeDeliveries` and `observeDeliveriesWithCompleteness` capture and validate
the entire bounded result returned by the reader inside each app's failure
boundary before recording the first observation to the sink.

## Contract

Each listing result must satisfy the existing `@ctr/github-app` delivery metadata
contract:

- The listing wrapper must be a non-null object with a boolean `complete` flag
  and an array `deliveries`.
- `deliveries` must be dense: every index from `0` to `length - 1` must be an
  own property of the array.
- Each row must be a non-null object with:
  - `id`: safe integer `>= 1`
  - `deliveredAt`: UTC timestamp string matching `YYYY-MM-DDTHH:mm:ssZ` with a
    finite `Date.parse` result
  - `statusCode`: integer in `0..599` (status `0` is valid and treated as
    unsuccessful)
  - `redelivery`: boolean
- Each property is read once into a fresh observation object containing only
  `app`, `id`, `deliveredAt`, `statusCode`, and `redelivery`; extra fields are
  omitted.

## Failure isolation

If the reader rejects, returns a non-object or malformed wrapper, returns a
non-boolean completeness flag, returns a sparse array, exposes an unreadable
field getter, or includes an invalid late row, that app's read returns:

- `read: 'failed'`
- `observed: 0`
- `recorded: 0`
- `sinkFailed: 0`
- `unsuccessful: []`

No row from that invalid listing is sent to the status sink, history reader, or
redrive path. Error details are never surfaced. The other app is still observed
independently, duplicate order and truncation accounting (`read: 'truncated'`)
are preserved, sink failures remain isolated per row, and scheduled ticks
continue on the next interval.

Live scheduling and durable persistence remain outside this change.
