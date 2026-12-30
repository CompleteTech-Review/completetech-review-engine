# Specialists field readback

`compareSpecialistsFieldReadback` recomputes the expected option IDs for every
approved item using `proposeSpecialistsFieldValues`, the approved caller input,
and a complete inventory for the same Project. It compares each scoped
observation by exact Project, item and Specialists field IDs. Option membership
is compared as a set, so order does not affect the result. Each item reports
missing and unexpected option IDs independently.

An item with no observation is `pending`; a present observation with no selected
options is a confirmed empty value and can verify an explicitly empty proposal.
The overall result is verified only when every proposed item has a matching
observation. Conflicting duplicate observations, unknown items, duplicate
option IDs and observations bound to a stale or recreated field ID are rejected.

This is a pure comparison. The caller remains responsible for approved input
provenance, observation freshness and authorization. It performs no Project
writes, remote reads or draft authorization, and it does not establish either
acceptance criterion for live Project writes. Writing the field from a draft
remains an owner decision as noted in issue 682.
