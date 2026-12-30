# DocSmith example case evidence

`evaluateDocSmithExampleCases` projects bounded, synthetic documentation example
observations into the existing DocSmith snapshot evaluator. Each observation and
caller verified association carries the installation, repository and full head
SHA, plus an exact identity made from document path, example ID and suite. The
caller must independently establish the association; a report supplied finding
link is not accepted by this adapter.

A finding can be promoted only when exactly one observation and exactly one
association share an identity, the run completed, and the case failed. Repeated
example IDs in distinct documents or suites remain distinct. Duplicate identities
are ambiguous and produce no association. Passing and skipped cases, unfinished
runs, and unrelated observations cannot promote findings. Existing evidence is
preserved. Example observations are retained as unlinked availability evidence,
so a complete collection with observations does not claim that all CI evidence is
absent. Partial collection reports availability as unknown; only complete empty
collection reports absence.

The adapter accepts bounded status and identity fields only. It does not accept or
return source code, stdout, failure messages or report URLs, and it never runs an
example or fetches a link. Scope checks establish consistency, not authorization,
current-head truth, tool provenance or association truth. This remains an offline
projection: production integration must provide independently verified
installation, repository and current head, complete collection state, observations
and association evidence before calling it.
