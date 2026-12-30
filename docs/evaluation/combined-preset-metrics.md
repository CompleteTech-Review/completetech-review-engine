# Combined preset metrics

`combinedPresetMetricsReport` in `packages/evaluation/src/combined-preset-metrics.ts`
combines grouped quality, actual cost, and first-review observations in one offline
report. Supply one set of trusted receipt/configuration pairs, independent
case-to-pull-request mappings and actual spend observations, admissions and verified
publications, plus the first-review cutoff and deadline. Inputs are expected to be
isolated to one tenant by the caller. The function does no network or storage access,
does not publish metrics, and does not select targets.

Groups are matched by corpus digest and the exact agent, agent version, preset, preset
version, model, and model version. The underlying receipt validation checks each
configuration digest; the composition also checks that both component reports retain
the same groups and configuration digest coverage. Different versions that share a
preset name remain separate groups. Results are deterministic when input arrays are
reordered.

The report retains grouped quality metrics and incomplete runs, the full cost coverage
and cost summary, `missingAdmissionCount`, and the complete `firstReview` breakdown
(`sampleCount`, `pending`, `failed`, `late`, and sorted `durationsMs`). Admission coverage
counts completed cases without matching admission evidence, including replays; incomplete
runs do not contribute. Cost coverage is independent of first-review
coverage: absent actual spend leaves cost unmeasured even when latency is known, and
absent publication leaves first-review duration unavailable even when spend is known.
A measured actual spend of zero remains zero. Missing values stay `null` or appear as
pending according to the existing component report contracts.

Evidence is supplied by the caller and is not authenticated by this report. Offline
composition does not establish production spend, durable GitHub publication, or a
quality threshold. Maintainers must separately assess whether supplied evidence is
suitable for those decisions.
