# VisualGuard CI evidence projection

The specialist inventory already names Storybook/Playwright screenshots and
pixelmatch or Chromatic as enhanced evidence; those names do not collect results.
`projectVisualGuardEvidence` is an offline projection for an individual finding.
It accepts only a Tier 1 or 2 reproduced test or runtime result whose trusted
correlation has the same finding fingerprint and head SHA. It preserves stronger
existing levels and provides plain card and summary text when no qualifying match
exists. A passing test, static annotation, or a result for another finding cannot
raise the level. A missing match does not prove that no CI ran.

The projection assumes a trusted caller has already authenticated the tenant and
repository, checked the current head and tool provenance, normalized the result,
and established that the result reproduces this exact finding. Fingerprints and
outcomes supplied by a customer report are not such proof. Do not pass untrusted
report data directly to it. Existing check annotations are non-countable without
their separate trusted correlation boundary. The present SARIF upload is not a
visual screenshot integration, and its current-head/storage race remains open as
explained in [evidence uploads](evidence-uploads.md).

This projection is not wired into the review runtime, dashboard card or summary.
The runtime and UI owners must connect it once the VisualGuard manifest and the
trusted ingestion and correlation boundaries exist. Action maintainers must supply
and test actual customer CI uploads; GitHub integration owners must implement and
test alert/check-run discovery and correlation. Those end-to-end acceptance criteria
and live tests remain open. This component makes no production activation decision.
