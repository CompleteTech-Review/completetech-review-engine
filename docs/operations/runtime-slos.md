# Runtime SLO definitions and readiness

Issue #711 requests published SLOs for first review (p50/p95), availability and
webhook acknowledgement, measured from telemetry. The following are initial
engineering objectives for a rolling 30-day window. They require operating-owner
adoption and production evidence before release acceptance; no compliance is claimed.

| Indicator               | Objective                                                                  | Current measurement                                                        |
| ----------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| API availability        | At least 99.9% successful eligible requests                                | `ctr.runtime.http.requests`, fixed route/outcome/status categories         |
| Webhook acknowledgement | At least 99% of eligible accepted deliveries acknowledged within 8 seconds | `ctr.runtime.http.duration`, webhook category, POST, 2xx, ok               |
| Time to first PR review | p50 at most 60 seconds; p95 at most 300 seconds                            | Unsupported until actual review publication has a durable receipt contract |

Availability includes POST requests to configured review/planner webhook ingress,
excluding caller failures (4xx); 5xx and disconnects remain failures. Count
`outcome=ok,status_class=2xx` as successes and include 5xx/none failures in the
denominator. Unknown routes, health and readiness endpoints are separate streams.
This is process-observed availability. It misses DNS, routing, TLS and process-down
failures and therefore needs an external probe before it represents service
availability. Missing data is unknown, never 100% available.

Acknowledgement measures receipt in the API `onRequest` hook to completion of the
response. `summarizeHttpWindow` accepts sanitized delta points for a complete,
aligned window established by the caller. For accepted POST webhook observations
with `2xx/ok`, divide the inclusive ≤8-second histogram bucket's window count by
the accepted duration count for that same window. For example, 3 observations at
or below 8 seconds out of 4 accepted durations yields 3/4 (75%). This is a
synthetic calculation, not a service result.

Do not feed raw cumulative totals to the delta adapter. The exporter uses
cumulative observations, but service name and version do not establish a unique
unchanged stream; privacy projection can omit series. Numeric values alone cannot
prove complete aligned endpoints or correct handling of resets and export loss.
The caller must establish those properties and supply window deltas; the adapter
does not do so. It returns unavailable for positive eligible categories without a
documented classification or for partial accepted duration counts; an empty
denominator yields null. It does not classify unknown cases or establish adoption.

A success percentile by itself hides rejected deliveries: report 5xx/disconnect
counts and process-observed availability alongside it. Ingress rejection, duplicate
handling, signature failures and validation errors are distinct outcomes, not
completed reviews. Collector naming/prefix conventions must be verified before
writing backend queries.

## Authoritative first-review contract

An eligible unit is one accepted review run for an immutable repository, pull
request and head binding. Start at its durable admission time. Finish only when an
actual GitHub PR review for that binding has a verified durable receipt. First means
the earliest confirmed receipt for that eligible unit. Duplicate deliveries,
workflow replay and publisher retries contribute once. Completed model execution,
mock CLI results, composer dry-run payloads and CheckRuns do not satisfy this event.
Unfinished eligible runs must appear as pending/late or failed; publishing only
successful durations would conceal missing reviews. Report cohort size, pending,
failed and late counts with p50/p95; an empty cohort yields no percentile.

The current main schema (`0012_publication_schema.sql`) permits mutable
`github_publications` of kind `review`, `check_run` or `status`. A non-null
`published_at` does not prove a verified PR-review receipt or preserve its first
transition. The separately proposed publisher dispatch lane currently writes only
CheckRuns from dry-run composition evidence. Its `kind='check_run'` timestamps are
ineligible. There is no supported actual-review producer in this slice.

Decision: this package deliberately exposes no first-publication recorder or
first-review metric. An after-COMMIT callback can be lost on crash, and re-emitting
callbacks can double count retries; neither is authoritative. A future producer must
persist immutable receipt evidence atomically with publication confirmation, bound
to durable admission and the exact head, and expose replayable cohort reporting or
an outbox with deduplicated consumption. Any schema/capability change must be
reserved in the shared migration sequence and qualified with actual PostgreSQL
rollback, retry, concurrency, crash-recovery and cross-tenant cases. This draft does
not reserve or add that migration. Issue #711 stays open until this capability and
telemetry-backed SLO evidence exist.

## Qualification and release acceptance

The source includes config/privacy/measurement tests, actual SDK local-collector
tests, API completion/disconnect hooks and built mock CLI integration. These check
that canaries are absent in exported bytes, disabled mode makes no requests,
export failure preserves review results, conflicting global registration and
partial registration release owned resources, and repeated shutdown and collector
refusal/timeout remain bounded. Run these with the pinned project toolchain,
including the API/review dependency builds required by the built CLI tests. Full
repository gates and independent final-head review remain required. No collector, production probe, production
traffic, credential, vendor account, on-call adoption or deployment is established
by this source change. Production dashboards and alert/on-call acceptance remain
separate work.

Issue #719 is closed in GitHub. That historical disposition does not establish
production telemetry coverage for this new SDK host. The worker also supports
opt-in runtime telemetry, disabled by default and configured as described in the
[worker telemetry operations guide](worker-runtime-telemetry.md). Publisher
instrumentation, external probes, operational adoption and production qualification
remain acceptance work under #711 and #721. This does not establish production
collector connectivity or SLO compliance.

The offline `summarizeFirstReviewCohort` entry point summarizes pre-validated
run and receipt inputs. It selects admissions in a half-open window and receipts
observed by the supplied cutoff, deduplicates retries by taking the earliest receipt
per run, and reports nearest-rank p50/p95 of completed runs alongside pending,
failed and late counts. Late overlaps those status counts; the caller supplies the
deadline. Empty completed cohorts have null percentiles. This calculation does not
verify receipt authenticity, collect telemetry, or establish production adoption.

The offline `summarizeWindowCounts` helper accepts complete, preclassified window
counts and returns process-observed availability and the accepted webhook
acknowledgement fraction. Callers exclude other routes and 4xx observations and
must account for collection gaps and counter resets before providing counts. Empty
denominators return null. This helper does not collect telemetry or establish
service availability or operational acceptance.

The offline HTTP window adapter accepts sanitized delta counts from a complete
window supplied by its caller. It returns unavailable for nonzero eligible
categories without a documented classification or incomplete accepted duration
counts. It does not decide their classification, verify collection completeness,
handle counter resets, or establish operational adoption.
