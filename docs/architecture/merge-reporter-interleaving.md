# Merge reporter interleaving evidence

`packages/review/test/merge-reporter-interleaving.test.ts` exercises one retained merge-group reuse coordinator with a deterministic in-memory `CheckRunWriter`. It holds each create, read and update until the test releases that operation. Two distinct group heads can therefore have queued checks and lifecycle transitions pending together while a duplicate delivery for one pending head is rejected without another writer call.

The successful and blocking conclusions are released in reverse order. Assertions bind each final record and check ID to its merge head, and the lifecycle requests carry the originating run's dashboard URL and output. A second interleaving makes one head's in-progress update uncertain and lets the other head complete. The uncertain head does not proceed to a completion read or update, remains reserved, and a later duplicate makes no write. Matching trees and review inputs take the coordinator's reuse publication path without invoking its specialist callback.

This is deterministic offline evidence for in-process isolation and coordinator reuse. It does not test a live GitHub client, durable leases or restart coordination, reconciliation of uncertain writes, or retry policy. Those remain caller responsibilities; the test does not establish that a remote write did or did not take effect after an uncertain result.
