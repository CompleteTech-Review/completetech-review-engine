# Offline planner write receipt

Refs #221, CTR-REQ-039 and CTR-REQ-040.

A write receipt attests that each object in an approved plan was read back and
matched the expected result. The receipt is bound to the repository, planning
session, draft version and draft digest supplied by the verified-plan workflow.
That workflow must establish write authority before handing off the plan.

## Receipt transitions

The input is a nonempty, ordered create, update or no-op diff with one entry per stable
object key. Each entry carries the expected content digest. Updates and no-ops
also carry the existing object's ID. The diff producer owns inventory, identity
resolution and dependency ordering. It represents existing views and field
options as no-ops to preserve their configuration.

| Step             | Condition                                                                                 | Result                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Start a mutation | The entry is next, no mutation is awaiting readback, and the pacing interval has elapsed. | Record that the entry is awaiting readback before the attempt.                   |
| Accept readback  | The key and digest match. An update or no-op also matches the expected ID.                | Record verified evidence for the entry. A no-op is verified by readback alone.   |
| Finalize         | Every planned entry has verified evidence and each identity is counted once.              | Freeze the receipt with its evidence and counts for creates, updates and no-ops. |

A replay of the same start or verified readback preserves the existing state.
A lost response leaves the entry awaiting readback. An absent, unavailable or
mismatched observation leaves it there. A later matching observation can
verify that entry without issuing the mutation again. The model rejects a
conflicting start, out-of-order readback, duplicate identity or different
draft binding. Finalization returns the same receipt on exact replay.

## Synthetic verification

The fixture at `packages/planner/test/write-receipt.test.ts` exercises a pure
reference model with synthetic digests, caller-supplied timestamps and an inert
in-memory project. It checks ordering, pacing, replay, incomplete readbacks and
counts.

```sh
pnpm --filter @ctr/planner exec vitest run test/write-receipt.test.ts
```

The live saga depends on the approved inventory and diff (#845), idempotent
object and edge handling (#673), authoritative project and field resolution
(#674), and durable pacing and readback (#675). A live caller must serialize
receipt state, prove the readback against the same scoped object and resolve
ambiguous outcomes before retrying. GitHub receipt posting is a downstream
step that consumes the finalized evidence.
