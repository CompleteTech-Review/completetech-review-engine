# Retry handler outcome partitions

`compareRetryHandlerOutcomePartitions` compares caller-normalized snapshots of
ordered `finite-code-set-first-match` handlers. Each snapshot and operation must
be complete. Operations are matched by unique operation ID and must be present in
both snapshots. Within each operation, handlers are evaluated in listed order;
the first handler listing a code, or the first default handler, wins.

Only codes in both operation domains with a winning handler on both sides enter a
partition. Added or removed domain members and codes unclassified on either side
are excluded. Retained codes are grouped by operation ID, winning before and
after handler IDs, and direction: unchanged winner and outcome, changed winner
with unchanged outcome, retry-to-terminal, or terminal-to-retry. This preserves
outcome reversals even when a handler ID stays the same and distinguishes a
renamed equivalent handler from an unchanged identity. Operations are processed
independently, including when they share error-code strings.

Snapshots are limited to 1,000 aggregate operations, domain members, handlers,
and handler code references per side. Identifiers are at most 128 characters,
source paths at most 512 characters, and output partitions at most 1,000. Duplicate
operation, handler, or domain identities, inconsistent source revisions,
unsupported matching modes, malformed records, and unmatched operation identities
are rejected. Results and codes are sorted deterministically; inputs are not
mutated.

Evidence is capped at `static_tool`. The helper compares supplied finite static
observations only; it does not calculate delays, interpret external errors, run
application code, or recommend policy. Callers are responsible for binding
snapshots and source references to the intended revisions. The helper remains
internal to `@ctr/evidence` and is not added to shared exports.
