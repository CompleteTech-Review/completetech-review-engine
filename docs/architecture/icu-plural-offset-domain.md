# ICU plural offset sample domain

`analyzeIcuPluralOffsetDomain` is an internal, offline helper for comparing ICU
plural branch reachability over a finite set of supplied integer count samples.
It returns selector names and count witnesses only; it never accepts or returns
message bodies. The result is `static_tool` only when the supplied provenance
origin is `executed`; claimed and inferred observations remain `model_inferred`.

## Input assumptions

The caller supplies nonnegative safe integer samples, a locale label for each
side, each side's nonnegative integer offset, its branch selectors, and explicit
category observations keyed by adjusted count. Category observations are the
locale rules for this comparison; this helper does not infer them from locale
names or fetch CLDR. Selector lists must be unique and include `other`. Exact
selectors match the original count first. Otherwise a nonnegative adjusted
count (`sample - offset`) is looked up in that side's category observations,
then a category selector is used when present, with `other` as fallback.

Only branches reachable on the source side and present on the target side are
considered for a target-unreachable diagnostic. Missing category evidence makes
the comparison inconclusive for reachability. Witnesses come only from the
supplied sample domain. A reported branch may still be reachable for a count
that was not supplied; this is not a universal locale or CLDR claim. Inputs are
bounded to 10,000 unique samples and 64 selectors per side, with bounded text.
