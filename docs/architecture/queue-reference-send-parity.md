# Queue reference send/receive parity

`encodeReference` in `@ctr/queue` is the single producer-side boundary that
formats opaque queue references before `QueueClient.send` dispatches a message.
Previously it tested `reference.id` directly against a regular expression and
read `reference.id` a second time when calling `JSON.stringify`. That allowed
two producer/consumer mismatches:

- Non-string identifiers (missing or `undefined`, `null`, numbers, booleans,
  arrays, boxed strings, or objects with `toString`) were coerced by
  `RegExp.prototype.test` and serialized in a form that `decodeReference`
  rejects.
- A changing getter on `id` could pass validation on the first read and emit a
  different or invalid value on the second read.

`encodeReference` now rejects null, primitive, and array inputs, destructures
`version` and `id` once, requires `version === 1` and `typeof id === 'string'`
matching `/^[A-Za-z0-9_-]{1,128}$/`, and serializes only those captured
primitive values.

Unchanged behavior:

- Opaque wire format remains `{"version":1,"id":"<id>"}` (at most 149 bytes,
  within the 160-byte `decodeReference` cap).
- Ordinary extra properties on the producer input continue to be stripped when
  encoding; `decodeReference` continues to reject extra keys in received bodies.
- Receipt handling, transport confirmation checks, and hosted retry or
  dead-letter queue settings are unchanged.

`packages/queue/test/queue-reference-send-parity.test.ts` exercises
`QueueClient.send` with an injected transport for changing accessors, missing
and coercible identifiers, non-object inputs, extra-field stripping, valid
boundary lengths (1 and 128), and `receive` round-tripping alongside malformed
sibling messages.

This offline unit suite does not establish live SQS durability, broker restart
persistence, or operator dead-letter alerting.
