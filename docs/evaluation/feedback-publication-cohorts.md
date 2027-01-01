# Historical feedback publication cohorts

`scoreFeedbackPrecisionPublicationCohorts` is a private, offline evaluation helper
around `scoreFeedbackPrecisionSeries`. It accepts independent `publishedAt`
observations keyed by every run referenced by a finding or supplied as metadata,
and by every finding, plus requested boundaries. Run metadata is optional; without
it, the run's preset is `null`.
At each boundary a finding enters the denominator only when both its run and the
finding itself have been published. Equality is inclusive. The helper returns
the existing agent, preset, provider, model and model revision groups for each
boundary; missing model dimensions stay `null`.

The helper validates the complete findings, signals, run metadata, publication
identities and boundaries before applying publication cutoffs. Signals for a
visible finding continue through the existing scorer, preserving attribution,
user-only verdicts, webhook redelivery handling, signal timing and reversible
`reopen` behavior. A finding remains in the cohort after it is reopened; its
verdict can return to undetermined. Equivalent offset spellings compare as the
same instant, at full fractional-second precision.

Publication observations and run/model provenance are trusted caller supplied
inputs. This helper checks completeness, uniqueness, shape and attribution, but
does not authenticate publication history or fetch GitHub data. Callers must
provide trustworthy observations and identities. Input sizes are bounded and
the existing product limit on finding and signal counts with the number of
boundaries remains in force. Validation and publication index construction each
scan their full input once. At a boundary, the helper scans findings to select
the cohort, gathers signals through a finding index, and looks up metadata only
for runs represented in that cohort. It does not scan all run publications or
all run metadata at each boundary. Boundary work scales with findings plus
signals belonging to eligible findings and metadata for eligible runs, after
linear one-time inventory processing.

This is an offline calculation. It does not collect production data, redesign a
dashboard or set alert thresholds. The existing fixed-cohort
`scoreFeedbackPrecisionSeries` remains available for callers that already have
a single cohort valid across all observations.
