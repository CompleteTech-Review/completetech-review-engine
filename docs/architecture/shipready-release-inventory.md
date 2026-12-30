# ShipReady paged release evidence inventory

`collectShipReadyReleaseInventory` is an internal offline adapter around the
existing ShipReady health collector and assessor. The caller supplies the admitted
installation, repository, head SHA, expected artifact digest, required names,
verified provenance, and injected readers. Every page request carries the same
installation, repository, head, and digest, along with an opaque continuation
cursor. A page is accepted only when its reported binding matches those captured
values.

Names are deduplicated and sorted before assessment, making overlapping pages
deterministic. Empty intermediate pages are valid when they return a new cursor.
Only a page with a null cursor establishes terminal coverage. Reader failures,
malformed pages, changed bindings, empty or repeated cursors, and more than 2,000
unique items leave coverage incomplete. Evidence already collected can still
establish presence, while an absent required name remains unknown unless a valid
terminal page was read within the assessor's item bound.

The adapter does not authorize readers, define required names or verification
policy, verify provenance signatures, or make live API calls. The caller must
admit the target, authorize the injected readers, verify provenance against its
trusted policy, and choose required names. Offline tests use recording readers
and synthetic provenance and health data; they do not establish live source
authorization, pagination behavior, or signature validity.
