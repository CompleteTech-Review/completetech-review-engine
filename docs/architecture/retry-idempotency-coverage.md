# Retry idempotency coverage

`compareRetryIdempotencyCoverage` compares caller-normalized operation inventories
from two revisions of the same repository. The caller supplies retained operation
IDs explicitly, and declares inventory completeness. Duplicate operation IDs or
retained IDs are invalid. Source locations are validated against each snapshot and
copied into findings from the after snapshot.

The checker only considers operations explicitly declared non-idempotent. It
reports a lost deduplication guarantee when a previously true declaration becomes
false or missing while the after snapshot still permits retries. It reports newly
enabled retries when the before total was one attempt and the after total is more
than one or unbounded, unless the after snapshot declares a deduplication guarantee.
Total attempts include the initial attempt; `null` means unbounded. Missing
deduplication metadata is reported as `missing`, distinct from an explicit `false`
declaration. Missing safety declarations, absent retained operations and incomplete
inventories are unassessable. HTTP methods are not used to infer idempotency.

Results carry `static_tool` evidence attribution. This is an offline comparison of
caller declarations: it does not execute operations, select policy defaults,
authenticate inventories, or establish that duplicate side effects occurred.
