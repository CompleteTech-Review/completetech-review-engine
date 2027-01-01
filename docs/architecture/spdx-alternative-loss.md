# SPDX alternative loss comparison

`compareSpdxAlternativeLoss` compares the caller's normalized expression observations
for matching component name and version pairs. It uses
`normalizeLicenseObservations` for parsing and known identifier checks, and reports
which minimal alternatives from the earlier expression cannot satisfy the later
expression. A prior set still satisfies the later expression when one of the later
minimal sets is a subset of that prior set.

Each alternative is a minimal set of required atoms. `AND` forms products of sets;
`OR` joins alternatives; supersets are removed. This makes ordering, absorption and
distribution compare equally while preserving every AND obligation. A `WITH` form
is one atom containing both the license and exception identifier. Results describe
this structure only and make no license selection, policy or legal assessment.

The helper is offline and internal to `@ctr/evidence`; it is not added to package
exports. The normalizer retains its input limits, parser behavior and evidence
ceiling. Provenance for both inventories is copied to the result, and the result is
`static_tool` only when both origins are caller-asserted `executed`; otherwise it is
`model_inferred`. This assertion is not verification of execution or source.

The conversion bounds each normalized expression to 256 minimal alternatives and
4,096 total emitted atoms. A product that would exceed the intermediate alternative
bound, or an output that exceeds the atom bound, is reported as inconclusive with
`alternative-limit`; no partial comparison is returned for that component. Unknown
identifiers, malformed expressions, and duplicate conflicting observations are
also inconclusive. Missing inventories have a top-level diagnostic. Components and
sets are sorted deterministically. Input and provenance validation errors continue
to come from the existing normalizer.
