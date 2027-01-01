# Discipline quality summary

`disciplineQualitySummary` builds one offline table from recorded evaluation inputs. It composes `disciplinePresetDetection`, `disciplineBlockingPrecision`, and `disciplinePresetRates`, keyed by corpus ID, revision and digest plus the complete agent, preset and model identities including each version. Model versions that share a display name remain separate. Rows are keyed by discipline, so input and report ordering does not affect the result.

Precision and recall use pooled true positives, false positives and false negatives from the detection report. Their denominators are reported independently. Blocking precision retains its matched and assessed blocking finding counts; clean case false block rate retains clean case and false block counts. Ratios are calculated by the source reports from pooled counts, never averaged across runs.

`runMembership` lists completed run IDs from each source report separately. `incompleteRuns` lists failed or otherwise incomplete runs and does not add them to metric totals. A `null` metric and `null` supporting counts mean that source report has no row for that discipline in the exact corpus and versioned group. A non-null ratio of `null` with zero counts means the source has a row, but its denominator is zero; for example, blocking precision is undefined when no blocking findings were assessed. The source-specific membership arrays make differences in included runs visible.

This summary covers quality metrics only. It does not report cost, latency, live evaluation, or release thresholds.
