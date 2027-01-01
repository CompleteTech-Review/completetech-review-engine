# Pipeline cancelled-run replacement context

`assessPipelineCancelReplacements` in `packages/evidence/src/pipeline-cancel-replacement.ts`
is an internal, offline helper that builds on `projectPipelineRunHistory` to identify
expected workflows where a cancelled Actions run has no observed successful replacement
on the reviewed head.

## Scope and boundaries

- Accepts a `PipelineRunHistoryRequest` plus optional caller-confirmed `replacementLinks`
  between distinct runs within one repository, head SHA, and expected workflow.
- Rejects cross-repository links (`invalid_scope`), self-links and malformed fields
  (`invalid_input`), and link arrays above `PIPELINE_CANCEL_REPLACEMENT_MAX_LINKS`
  (`size_limit`).
- Ignores and counts links for other head SHAs or unrelated workflows on the same
  repository, and deduplicates exact repeated links.
- Never infers chronology or replacement from numeric run IDs, and never merges retries
  of one run with a different run. Within each run, `projectPipelineRunHistory` resolves
  attempts to the latest attempt.
- Emits static review context only (`evidenceMode: 'static_context'`). Performs no GitHub
  Actions reads, log reads, workflow execution, or reproduction claims. Remains internal
  to `packages/evidence` (not exported from `packages/evidence/src/index.ts`).

## Replacement outcomes

For each run whose latest attempt is `completed` with conclusion `cancelled`, the helper
follows explicit replacement links inside that workflow up to
`PIPELINE_CANCEL_REPLACEMENT_MAX_CHAIN_LENGTH` hops and reports one outcome:

- `completed_success`: the chain ends at a distinct completed run whose latest attempt
  concluded `success`.
- `completed_unsuccessful`: the chain ends at a distinct completed run whose latest
  attempt did not conclude `success` (including `failure`, `timed_out`, or another
  `cancelled` run with no outgoing link).
- `pending_successor`: the chain ends at a distinct run whose latest attempt is pending.
- `no_known_successor`: no explicit outgoing replacement link exists for the cancelled run.
- `unresolved`: the history is truncated (`truncated_history`), a link points to a run
  missing from the workflow projection (`dangling_link`), a run has multiple distinct
  outgoing links (`fork`), the links form a cycle (`cycle`), or traversal exceeds the
  chain bound (`chain_limit_exceeded`).

Truncated histories remain `unresolved` even when a replacement chain ending in `success`
was observed in the partial input. Output ordering is deterministic and invariant under
input permutations of workflows, records, and replacement links.

## Offline limits

This helper does not fetch GitHub Actions runs, derive replacement links automatically,
or determine whether a workflow actually ran in CI beyond the caller-supplied history.
Live Actions ingestion and authorization remain outside `packages/evidence`.
