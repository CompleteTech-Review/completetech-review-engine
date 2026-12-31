# JourneyWise analytics enum emission fit

`compareAnalyticsEnumEmissionFit` compares caller-normalized base and head
observations with the corresponding analytics event inventories. It matches an
observation by event, property, and stable emission identity. A moved call site
keeps that identity and reports any finding with its head path and line.

A property is checked only when its declaration is a closed union of string
literals on the head side. A head literal outside that allowed set is reported
when the matching base observation was not already incompatible. Thus a changed
literal can be found even when the declaration is unchanged, while retained bad
values do not become new findings. New allowed enum values are accepted.

Missing/absent observations, dynamic values, and incomplete inventories are
represented as `model_inferred` uncertainties. An incompatible head literal
with a matching absent or dynamic base observation cannot be classified as new.
An unmatched head literal may still produce a finding, but its missing base
observation makes the result inconclusive. Findings also carry `model_inferred`
evidence: the observations and
source locations are caller supplied, and this helper does not establish
extraction coverage or execute application code. Inputs and output are bounded,
conflicting values for one event/property/identity are rejected, and results are
sorted deterministically. This helper does not collect runtime analytics or
parse source schemas.
