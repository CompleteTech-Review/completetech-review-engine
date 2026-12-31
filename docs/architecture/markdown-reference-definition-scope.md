# Markdown reference definition scope

`compareMarkdownReferenceDefinitionScope` compares caller supplied reference uses and definitions across two explicit fragment assembly orders. It accepts normalized labels and destinations and does not parse Markdown, render output, retrieve destinations, or infer a publishing platform's behavior.

Fragments have stable unique IDs for order and attribution; their display names may repeat. Uses and definitions carry their fragment ID, output document path, source line, and normalized label. Destinations are compared as supplied. Within an assembled output document, the first definition for a label wins: assembly order is primary, then source line within a fragment. Labels are scoped to output document paths.

A retarget is reported only for an occurrence present in both inventories with the same document and label, where both first definitions exist and their destinations differ. Results retain the use and both winning definition coordinates, and are sorted by occurrence ID. Identical destinations do not produce a finding even if another definition wins.

Both orders must enumerate every supplied fragment exactly once. Missing or partial orders return `complete: false` and no findings. Duplicate or unknown order IDs, malformed records, duplicate occurrence IDs, and inventories over the bounded limits are rejected with a generic input error. Evidence is `static_tool`; callers remain responsible for extraction provenance and completeness. This implements only the stated first-definition convention and makes no broader claim about publication behavior.
