# Admitted receipt aware suggestion preview

`previewAdmittedSuggestionsWithPostedFingerprints` is an opt-in offline preview. It
uses the same admitted capture checks, double-read revalidation, and detached edit
preparation as `previewAdmittedSuggestions`, then passes the checked snapshot and
original finding-index keyed edits to `planReviewWithPostedFingerprints`.

The caller supplies an already projected `PostedFingerprintHistory`. Confirmed
fingerprints are removed before inline budget selection, so they do not consume
slots. Suggestions that remain selected keep their original finding indexes and
are rendered against the admitted capture and reviewed commit. The result is a
plan only: it performs no storage, GitHub writes, or live authorization.

Planned fingerprints are provisional until publication is confirmed. Upstream
callers must withhold ambiguous or incomplete receipt history; this adapter trusts
the supplied projection and does not reconstruct or authorize receipt history.

The worker replay test covers a second push where one finding was confirmed on the
first push and another was not. It verifies that only the latter suggestion is
rendered on the second reviewed commit, and that mismatched history scope produces
no plan.
