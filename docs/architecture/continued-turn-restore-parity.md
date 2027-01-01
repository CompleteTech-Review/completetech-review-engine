# Continued turn restore parity

`apps/worker/test/continued-turn-restore-parity.test.ts` drives
`createModelNodeDispatcher` with the real workflow graph replay and a recording
synthetic executor. It compares one uninterrupted run of three continued turns
and a fresh sibling with a run that reconstructs the dispatcher from `read`
material at every turn boundary. The assertion compares serialized contexts,
stored material and transcript order, workflow outputs and model usage metadata.

The fixture also gives two branches the same text and verifies that the continued
request carries only its named predecessor's transcript. A restored predecessor
with a different model revision fails before producing material. A restored
transcript at the 1,000 message limit can form the request, but storage of the
next transcript fails; the failed descendant has no readable material. This
checks the current in-memory adapter and synthetic executor offline. It does not
establish durable atomic persistence, provider behavior, workflow schema changes
or authorization; those remain caller responsibilities.
