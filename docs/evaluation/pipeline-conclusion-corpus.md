# Pipeline conclusion attribution corpus

`pipeline-conclusion-corpus-v1/corpus.json` is a synthetic, offline fixture for
`readPipelineRunHistoryPages` and `projectPipelineRunHistory`. The replay injects
normalized page records and makes no GitHub requests. Labels were authored in the
fixture independently of the replay output and identify the workflow, run, final
attempt, completed status, and exact conclusion.

## Coverage

The corpus includes all nine supported completed conclusions: `success`, `failure`,
`cancelled`, `skipped`, `timed_out`, `action_required`, `neutral`, `stale`, and
`startup_failure`. One run has an earlier success followed by a final failure, so
the final label must retain the non-success conclusion. Other cases include a
pending rerun, an unrelated head, an unrelated workflow, an exact repeated page
row, and a page sequence without terminal completion.

The replay scores labels one to one, so duplicate observations cannot satisfy a
single label more than once. A deliberately changed conclusion label produces one
extra and one miss. Reversing input record and workflow order produces the same
projection. Ignored and deduplicated counts are asserted exactly for every case.
The reported precision and recall are descriptive measurements; the replay sets
no quality floor.

## Results

The replay contains 12 independently labeled completed run conclusions. It
observed 12, with 12 true positives, zero extras, and zero misses: precision 1.0
and recall 1.0. The mixed completed-history case covers all nine conclusion values;
the pending-rerun and truncated-history cases contribute the other three labels.

Pending latest attempts are listed as unavailable for final conclusion
attribution. A truncated page sequence can still attribute completed rows that
were received, but whole-history completion is unavailable because no terminal
page confirmed collection finished. In both cases the projection does not claim
completed history. The corpus does not measure live GitHub pagination, provider
normalization, or conclusions absent from the supplied pages.
