# VisualGuard CI evidence projection

The specialist inventory already names Storybook/Playwright screenshots and
pixelmatch or Chromatic as enhanced evidence; those names do not collect results.
`projectVisualGuardEvidence` is an offline projection for an individual finding.
It accepts only a verified CI-origin Tier 1 or 2 reproduced test or runtime result whose trusted
correlation has the same finding fingerprint and head SHA. It preserves stronger
existing levels and provides plain card and summary text when no qualifying match
exists. A passing test, static annotation, or a result for another finding cannot
raise the level. A missing match does not prove that no CI ran.

`assessVisualGuardEvidence` provides a review-level assessment alongside the
single-finding projection. It accepts a list of findings and a collection bound
to a trusted `currentHeadSha` with an explicit `complete` flag, validates that
every finding matches `currentHeadSha`, and reuses `projectVisualGuardEvidence`
for each finding. It returns a review-level `availability` (`available`,
`absent`, or `unknown`), card and summary text even when there are zero
findings:

- A complete empty collection (or one containing only stale, non-CI-origin,
  Tier 0, or non-qualifying entries) reports `absent` and states plainly that no
  current CI visual evidence is available for the review.
- An incomplete collection with no qualifying current CI result reports `unknown`
  and signals that discovery is incomplete.
- A passing or unrelated current CI-origin Tier 1 or 2 test or runtime result
  establishes `available` without promoting findings; if discovery is
  incomplete, the summary appends that discovery is incomplete.

The projection and review-level assessment assume a trusted caller has already
authenticated the tenant and repository, checked the current head, tool
provenance and CI origin, normalized the result, determined collection
completeness, and established that a reproduced result reproduces an exact
finding. Fingerprints and outcomes supplied by a customer report are not such
proof. Do not pass untrusted report data directly to either function. Existing
check annotations are non-countable without their separate trusted correlation
boundary. The present SARIF upload is not a visual screenshot integration, and
its current-head/storage race remains open as explained in
[evidence uploads](evidence-uploads.md).

This projection and review-level assessment are not wired into the review
runtime, dashboard card, or publishing summary.
The existing [VisualGuard manifest](../../schemas/specialists/agent-visual-guard.v1.json)
can be registered using the [operator registration path](../operations/register-specialists.md).
Runtime owners must bind it to a review run, resolve its evidence sources, and
connect trusted ingestion and finding correlation. The runtime and UI owners must
then connect the projection and review-level assessment. Action maintainers must
supply and test actual customer CI uploads; GitHub integration owners must
implement and test alert/check-run discovery and correlation. Those end-to-end
acceptance criteria and live tests remain open. This component makes no
production activation decision.
