# Publication series dashboard replay

`fixtures/evaluation/publication-series-dashboard-replay-v1/fixture.json` is a
synthetic, shared contract fixture for the changing-cohort evaluation scorer and
the dashboard preview. It contains findings with trusted model provenance, run
preset metadata, independent run and finding `publishedAt` observations, user
feedback signals, three observation boundaries, and expected series rows.

The fixture covers:

- **Two revisions sharing an agent and preset**: `dependency-reviewer` with
  preset `Standard`, provider `ExampleAI`, and model `ReviewModel` produces
  separate series for `rev-1` and `rev-2`.
- **Published finding with no verdict**: `finding-r1-noverdict` is published
  at `2026-11-01T10:00:00Z` with no signals, so it counts as undetermined at
  every boundary.
- **Later rejection**: `finding-r2-later-reject` is accepted at
  `2026-11-01T09:50:00Z` (`thumbs_up`) and dismissed at `2026-11-01T12:00:00Z`
  (`dismiss`), changing `rev-2` from `100.0%` at the first boundary to `0.0%`
  at the second and third boundaries.
- **Staggered finding publication**: `finding-r1-future` belongs to the
  already-published run `run-dep-rev1`, but is published at
  `2026-11-01T11:30:00Z` with a rejection at `2026-11-01T11:45:00Z`. It is
  excluded from the `2026-11-01T10:00:00Z` row (`2` findings, `100.0%`) and
  enters at `2026-11-01T12:00:00Z` (`3` findings, `50.0%`). `finding-r2-after-all`
  is published at `2026-11-01T15:00:00Z` and never appears in any boundary row.
- **Agent absent at the first boundary**: `style-reviewer` (`Thorough` preset)
  and its run `run-style-late` are published after `2026-11-01T10:00:00Z`. It
  has no row at the first boundary and appears at `2026-11-01T12:00:00Z` and
  `2026-11-01T14:00:00Z` with one undetermined finding and `Unavailable`
  precision.

The evaluation test
(`packages/evaluation/test/publication-series-dashboard-replay.test.ts`) passes
the fixture inputs to `scoreFeedbackPrecisionPublicationCohorts`, checks exact
equality with `expectedPoints`, and verifies that removing all future findings
and runs leaves the first-boundary rows unchanged. The web test
(`apps/web/test/publication-series-dashboard-replay.test.tsx`) imports only the
JSON fixture and renders its `expectedPoints` through `AgentSeries`, inspecting
the section heading, table captions, column headings, observation times,
verdict counts, and formatted percentages. It has no dependency on the
evaluation package.

This checks offline data compatibility only. It does not establish live
feedback capture, quality targets, alert thresholds, or approved dashboard
designs.
