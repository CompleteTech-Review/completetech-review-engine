# Recommendation checkbox binding

`renderRecommendationChecklist` validates a `RecommendationDraft` through
`digestRecommendationDraft` and renders its version, digest, stable recommendation
IDs, labels, specialist IDs, supplied sources and full recommendation text. Each
recommendation is one checkbox row; every line of multiline recommendation text is
prefixed so it cannot be mistaken for another row. The renderer is limited to
1,000 recommendations and 65,536 UTF-8 bytes.

`bindRecommendationChecklistEdit` requires the submitted original Markdown to equal
the canonical rendering of the current draft byte for byte. It then compares the
edited Markdown line by line and accepts changes only to `[ ]`, `[x]` or `[X]` on
known recommendation rows. Added, removed, reordered or otherwise edited content,
including stale versions, labels, sources or digests, is rejected. The resulting
selection carries the current version and digest and is passed to
`applyRecommendationDecisions`: checked recommendations become decided requirements
and unchecked recommendations remain proposed, both with the original attribution.

This is an offline binding helper. The caller owns actor verification and must
protect the selected draft and persist decisions with an atomic current-draft check.
It does not read or write GitHub, authorize a person, or change interview answer
syntax.
