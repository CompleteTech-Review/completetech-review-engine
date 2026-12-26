# Executable synthetic evaluation

Refs #309, #405, #409 and #410; CTR-REQ-024/026/049/050.

`@ctr/evaluation` runs the real fixed mock review pipeline and publication composer
against independently authored synthetic cases, then commits tenant-scoped scored
metadata before returning a result. It supports `mock-default-v1` only. No model
quality floor, live provider conformance, real inference cost or launch acceptance
is established by these synthetic results. The original Product Spec section 18A
was unavailable; this is a replacement engineering contract.

The private companion evaluation repository's version 1 case shape is a draft
input contract. Its corpus cases, diffs and review outcomes must not be copied
into this repository or public artifacts. Engine tests author their own synthetic
cases. A supplied `corpusRevision` identifies an operator's chosen source; it does
not authenticate provenance.

## Operator invocation

Build dependencies with `pnpm exec turbo run build --filter=@ctr/evaluation...`.
Configure dedicated `CTR_EVALUATION_DATABASE_URL`, trusted
`CTR_EVALUATION_TENANT_ID` and optional `CTR_EVALUATION_DATABASE_SCHEMA` (default
`public`), then run:

```sh
pnpm --filter @ctr/evaluation evaluate --root /owned/synthetic-corpus \
  --manifest manifest.json --run-id 10000000-0000-4000-8000-000000000001
```

The production package exposes `ctr-evaluate` with the same flags. Credentials
never fall back to migration `DATABASE_URL`. Use a dedicated checked tenant role
with SELECT/INSERT on `eval_corpora` and `eval_results`, and SELECT/INSERT/UPDATE
on `eval_runs`; grant schema usage and the tenant guard function as required by
administrator provisioning. It must not own schema/tables, bypass RLS, inherit
roles or access global stores. No corpus source text is stored in these tables.

`CTR_EVALUATION_PER_CASE_TIMEOUT_MS` defaults to 10000 and is limited to 1–10000;
`CTR_EVALUATION_TOTAL_TIMEOUT_MS` defaults to 60000 and is limited to 1–60000.
`--baseline-run-id UUID` compares precision against a completed immutable run
with the exact corpus and configuration identities. Null-denominator precision is
not comparable. This bounded precision comparison does not implement every
quality, latency or cost gate. An incomplete run never becomes a clean sample.

## Input and execution bounds

The manifest has exact keys `version:1`, `id`, `corpusRevision`, and `cases`.
Each case entry supplies `path`, SHA-256 `sha256`, and explicit expected finding
`matchers` (`title` and optional positive `line`). Case v1 files contain base/head
local snapshot paths, repository paths and hashes, a diff path, expected findings,
labels and synthetic source provenance. Unknown versions/keys, duplicate identities,
unsafe paths, symlinks, invalid UTF-8, binary bytes and hash mismatches fail closed.
Positive labels require exact matchers; a rationale is not semantic ground truth.

The loader reads at most 32 cases, a 64 KiB manifest, 1 MiB per referenced file and
8 MiB in total. The fixed stage receives copied data, no caller executable, no
inherited environment or execution arguments, a 256 MiB worker heap limit and a
bounded deadline. Cancellation waits for the actual owned worker's termination.
The observed runner hash covers executable files within the evaluation, review
and core package directories, with Node identity recorded separately. Linux directory
and file descriptors anchor traversal and reads; no symlink target is followed after
a pathname check. File type, size and change detection use the descriptor actually
read, with nonblocking opens for nonregular files. Observation is bounded to 512
executable files, 512 directories, depth 8, 4 MiB per file and 16 MiB total. It does not
cover the complete transitive dependency tree and is not signed build provenance
or an authenticated source revision.

Completed metrics record one-to-one TP/FP/FN, blocking precision, clean false-block
rate, inline comments, measured stage latency and synthetic usage. Zero-denominator
ratios are null. Monetary cost is null/`not_measured`. Failed, timed-out, cancelled
and unrun cases retain explicit states and no successful quality aggregate.

For `mock-default-v1`, the runtime and CLI return a single-run `presetReport` with
`version: 1`, `preset: "default"`, and the receipt's terminal `status`. `metrics`
contains the receipt's aggregate for a completed run and is `null` for other
terminal statuses. `timeToFirstReview` and `costPerPr` are `null`. Their status
fields, `timeToFirstReviewStatus` and `costPerPrStatus`, are `not_measured`.
The recorded stage elapsed time and synthetic token usage describe the mock run.

The persisted run configuration records agent `mock-reviewer` at version `1.0.0`
and model `ctr-mock/heuristic-v1` for the `default` preset. `preset` is the only
configuration label in `presetReport` version 1. Before returning the report, the
runtime checks the receipt's configuration digest against the fixed configuration
for both fresh runs and replays. Independent receipt readers need the trusted
configuration to verify the label. Reporting across agents, presets, and models
(#410) depends on trusted identities for additional configurations in #409. The
M1 baseline is tracked in #411.

## Clean-case false-block measurement

Issue #408 records that independently reviewed clean cases for all five M1
disciplines exist in the private companion corpus. This repository does not
contain or independently verify those cases. The mock scorer counts completed
clean cases and their blocking workflow decisions, and reports the numerator,
denominator and null for an empty denominator. Its synthetic result is not a
specialist false-block rate.

The supported-agent criterion remains open: the fixed executor and scorer admit
only the mock reviewer, and the persisted case results do not retain discipline
labels. Recorded-reference storage is not proof of execution. A supported path
must execute the accepted cases with each intended M1 agent and configuration,
preserve per-discipline outcomes and denominators with source, model and workflow
provenance, and integrate validated rates into measurement and the applicable
gate. The evaluation owners must obtain the private corpus and approved provider
access, verify the persisted evidence and run the live measurements. The owner
must establish any quality thresholds; this mock calculation sets none.

## Persistence and recovery

Provisional migration 0041 adds FORCE-RLS corpus/run/result metadata, composite tenant keys,
immutable evidence, leases and fenced epochs. Equal terminal retries replay the
original receipt without claiming a new execution. Different corpus/configuration
identity conflicts. An expired running lease can be reclaimed only with matching
identity; stale finishers cannot overwrite results. Final result insertion and
terminal state commit atomically through the checked tenant factory. Unconfirmed
commit returns unavailable. Cancellation racing a committed completed receipt
refuses this invocation's successful response; the durable receipt remains truthful
and can be inspected/replayed later.

The epoch fence and receipt/metric validation are enforced by the trusted evaluation
store API and its atomic transaction. The SQL triggers alone do not authenticate a
writer's lease epoch or recompute a receipt. The service role has direct INSERT on
results and UPDATE on runs; an arbitrary SQL writer with those effective grants could
write under another claim or fabricate a terminal outcome. Restricting that writer
requires a separately designed fenced database privilege protocol compatible with
the tenant-role boundary; this remains open and is not a guarantee of this migration.
A stale worker using the store API is fenced by its epoch check.

Statement-level triggers refuse TRUNCATE on each evidence table, including CASCADE.
This protects ordinary owner operations, not an owner able to alter schema or disable
triggers.

Disabling the executable is the ordinary rollback. The down migration refuses to
remove retained evaluation evidence. Deployed grants, full migration-chain catalog
verification and actual owned PostgreSQL/CLI acceptance are separate required gates;
prepared tests alone are not evidence of execution.

Migration 0041 depends on the reserved registry migration 0040 being accepted and the combined current chain being qualified; this source is not merge approval.

Migration 0051 extends the evaluation store with `recorded-reference-v1` records.
These records identify an agent, preset and model by bounded names and separate
version strings. Their `ctr-eval/recorded-reference-v1` provenance identifies a
recording path, not an executable runner or proof that a provider ran. The caller
is responsible for the truth and provenance of recorded evidence. This storage
interface does not enable providers or extend the CLI's fixed mock executor. The
mock runner's provenance remains bound to its fixed configuration. Baseline pins
require the same tenant, completed run, corpus, digest and stored configuration;
a caller-supplied digest alone is not proof of configuration equality. Downgrading
migration 0051 refuses retained reference records; disable the recording path while
preserving evidence instead.

## Local precision regression comparison

The internal `comparePrecision` comparator accepts two trusted, tenant-scoped
receipts and an optional policy `{ version: 1, maxPrecisionDecline: number }`.
The tolerance is an absolute precision ratio difference in the range 0–1; a
larger decline regresses, while equality at the threshold passes. With no policy,
version 1 uses zero tolerance, preserving the runtime's existing behavior. The
result includes the applied version and tolerance, including for incomparable
receipts. The runtime reports this default policy with a requested baseline.

Comparison requires matching corpus and configuration digests, configurations
bound to those digests, and matching runner versions. Both runs must be completed
and have consistent precision ratios derived from nonnegative safe-integer finding counts. Different executable digests are allowed: the
comparison can assess a changed implementation. These checks do not authenticate
receipts, establish tenant identity or prove execution; callers must obtain both
receipts from their trusted tenant-scoped store. The store's existing baseline pin
also requires a completed matching run and rejects an invalid pin. A null metric or
incompatible receipt presented to the comparator yields `not_comparable`.

The CLI flags are unchanged. When `--baseline-run-id` is supplied, JSON stdout
includes `baseline.policy` with the applied version and tolerance, including when
the result is `not_comparable`. This local comparison chooses no production policy
and does not change CI checks, nightly execution or merge rules. Evaluation owners must select and version any
production tolerance and integrate the comparator with authorized execution and
required checks before it can block merges.
