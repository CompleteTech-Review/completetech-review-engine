# Offline protobuf extension range loss

`diffProtobufExtensionRangeLoss` compares caller-normalized message descriptors
from two revisions. Messages are matched by exact fully qualified `fullName`, so
packages with the same short message name remain independent. Extension ranges
use the protobuf descriptor's half-open `[start, end)` endpoints. The comparator
sorts and unions overlapping or adjacent ranges before subtracting retained head
coverage from base coverage, and reports each exact removed span with its base
range source reference when available. Added coverage does not produce a loss.

The comparison accepts at most 1,000 messages and 10,000 total ranges per
inventory. It validates message names, endpoint bounds, and optional `{ file,
line }` references, rejects duplicate messages and sparse or malformed inputs,
does not mutate caller data, and orders diagnostics deterministically. Unknown
or incomplete inventories and incomplete retained messages produce explicit
notices and suppress range-loss conclusions that depend on those descriptors.
All observations are capped at `evidenceLevel: 'static_tool'`.

The caller must authenticate and bind normalized descriptors to the intended
revisions. This module does not parse `.proto` files, resolve imports, execute
extensions, or establish runtime compatibility. Reserved field numbers are
outside this check. Extraction completeness, authenticated revision binding,
runtime extension behavior, and release policy remain caller or owner
responsibilities.
