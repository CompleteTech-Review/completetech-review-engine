# JourneyWise trace attempt evidence

`assessJourneyTraceAttempts` accepts normalized Playwright attempt and artifact
observations for one finding. It groups them by installation, repository, head,
trusted project, test ID and attempt ID before calling the existing JourneyWise
CI assessment helper. Evidence can raise the finding level only when the current
head-bound finding is explicitly linked by both a failed attempt and its
artifact. A passing retry, another browser project, an unknown attempt, a stale
head or an artifact without that link cannot lend evidence to the finding.

The adapter assesses each linked failed attempt independently and deduplicates
references within that attempt. Conflicting status or finding links for the same
attempt prevent its assessment. Unmatched artifact references remain available
in `unmatchedEvidenceRefs` for informational display. Empty complete input says
that no CI evidence was available; attempts or artifacts without a match report
that evidence exists, with an incomplete notice when collection is incomplete.

Inputs are normalized observations supplied by a caller. This adapter does not
authenticate project identity, prove artifact provenance, inspect archive
contents, choose a retry policy or connect to browser services. Those claims
must be established by the authorized ingestion boundary.
