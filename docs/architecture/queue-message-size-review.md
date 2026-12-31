# Offline queue message size review

`reviewQueueMessageSize` is an internal, bounded helper in `@ctr/evidence`. A caller supplies one producer, queue bindings and consumer bindings for a single exact queue path and revision. The helper compares declared maximum message sizes and known encoding overhead; it does not parse configuration or inspect message bodies.

## Input contract

- `headSha` is a 40 character lowercase hexadecimal commit ID. Producer, queue and consumer records must all carry the same non-empty revision.
- Every declared maximum and known overhead uses an explicit `bytes`, `KiB`, `MiB` or `GiB` unit and a non-negative safe integer. Values are compared exactly after conversion to bytes. Maximums may instead be explicitly `unknown`.
- Each queue is identified by exact `scope` and `name`. Consumers include that queue identity and exact `group` and `name`. A consumer must bind to a supplied queue. Duplicate queue or consumer bindings and mixed revisions are rejected.
- Every source has a non-empty file coordinate and may include a positive line number. Results retain those coordinates, revision, queue and consumer identities, and `headSha`; no payload is retained.
- Queue and consumer records include a payload `representation` and encoding `overhead`. Representation may be explicitly unknown; overhead is either a known byte amount or unknown. Inputs are capped at 1,000 queue and 1,000 consumer entries.

## Comparison and limits

Each downstream queue or consumer maximum is compared with the producer maximum plus the known overhead declared for that stage. A strictly larger required size yields `producer-size-exceeds-limit`; equality is accepted. Distinct consumer limits are assessed independently. Unknown settings, unknown overhead or different representations produce `unresolved` observations rather than a size conclusion. Observations are sorted deterministically and carry only `model_inferred` evidence.

This is a comparison of caller-supplied declarations. The caller must bind identities, revisions and coordinates to the intended source. The helper cannot establish that serialization or framing overhead is complete, that representations are truly equivalent, or that a broker or consumer enforces its declared limit. It does not simulate traffic, infer message loss, or establish runtime behavior.
