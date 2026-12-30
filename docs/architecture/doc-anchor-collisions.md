# Documentation anchor collisions

`analyzeDocAnchorCollisions` checks a caller-supplied renderer inventory for exact duplicate IDs inside each document. Each file supplies every anchor occurrence as its exact rendered `id` and one-based source `line`. Producers must preserve occurrences instead of converting IDs to a set or map: doing so loses duplicate declarations. Preserve the renderer's IDs, including generated suffixes, without applying a slug algorithm or normalizing case.

Files are independent, so the same ID in different documents is not a collision. Repeated identical observations at the same line are deduplicated; a collision requires the same exact ID at more than one distinct line in one file. Output files are sorted by path, IDs by exact string order, and locations by line. An omitted `anchors` inventory is `unavailable`; an empty inventory is `clean`.

The helper accepts at most 1,000 files and 1,000 aggregate occurrences, uses the internal documentation link check's 512-character path and 2,048-character string limits, and rejects malformed records with a generic error. It does not parse Markdown, generate slugs, resolve references, make external requests, or render documents. Producers remain responsible for complete inventories and trustworthy source locations.
