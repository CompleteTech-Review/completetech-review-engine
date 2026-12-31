# Retry error route cycles

`analyzeRetryErrorRouteCycles` checks caller-normalized route records for a
closed cycle in which retryable handlers reclassify an error and move to the
next handler. A route state is scoped by policy ID, handler ID and error class,
so equal error names in unrelated policies do not join their graphs. A cycle is
reported only when every transition in its witness is explicitly known to
reset its local attempt counter and the policy explicitly records that no
shared attempt bound is established.

The input distinguishes an explicit exit (`null`) from a missing link, and a
terminal classification from an incomplete classification. Unresolved links,
unknown classifications, counter behavior that is inherited or unclear, and
unknown shared bounds do not become proven cycles. Diagnostics and cycle
witnesses are sorted deterministically and carry the supplied source lines.
Inputs are limited to 1,000 policies and 1,000 routes; traversal is bounded by
the normalized route count.

This is an offline `static_tool` check over facts supplied by a caller. It does
not parse source files, establish that normalization is complete or correct,
interpret framework defaults, execute retries, or prove that a runtime loop
occurred. Callers remain responsible for binding policy identities, extracted
classifications, links, counter behavior and locations to the intended source
revision. Runtime retry behavior and workflow policy are outside this check.
