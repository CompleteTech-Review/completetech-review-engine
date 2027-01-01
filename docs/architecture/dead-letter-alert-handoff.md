# Dead-letter alert handoff

`handoffDeadLetterAlert` provides an offline, single-pass alert handoff for
observations from a dead-letter queue. It accepts an injected reader that is
explicitly designated with `role: 'dead-letter'` and returns the existing
`ReceiveResult` shape, plus a notification callback.

## Behavior

- Counts both decoded `deliveries` and `rejected` entries because poison
  messages may be undecodable.
- Counts entries missing a non-empty receipt handle in `missingReceiptCount`.
- Validates that the returned batch does not exceed the requested `maxMessages`
  or `MAX_DEAD_LETTER_BATCH_SIZE` (`10`) and that every entry is an object.
- Calls the notifier only when `observedCount > 0`, passing a frozen
  `DeadLetterObservation` containing only bounded numeric counts.
- Distinguishes four outcomes:
  - `empty`: read succeeded with zero observed entries (notifier is not called).
  - `alerted`: work was observed and the notifier completed without throwing.
  - `read_failed`: read failed, aborted, or returned an invalid/oversized result
    (`reason`: `'aborted' | 'invalid_response' | 'reader_error'`).
  - `notify_failed`: work was observed, but the notifier threw or rejected
    (`reason`: `'aborted' | 'notifier_error'`), with the bounded observation
    retained on the result.

## Boundaries and limits

- Never forwards message bodies, reference IDs, receipt handles, or raw error
  messages/stacks from the reader or notifier.
- Never deletes messages, redrives them, changes visibility, schedules polling,
  or configures AWS resources or credentials.
- Does not modify `@ctr/queue` exports, ingress, or deployment infrastructure.
- Offline tests using a local SQS SDK stand-in do not prove hosted queue
  durability, CloudWatch alarm configuration, or delivery to an approved human
  operator.
