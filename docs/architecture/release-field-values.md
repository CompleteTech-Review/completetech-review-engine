# Offline Release field proposals

`proposeReleaseFieldValues` resolves one caller-supplied milestone identity for every supplied Project item. It requires a complete milestone observation and complete Project inventory bound to the same Project. It follows the currently observed milestone ID to its exact current title, then proposes that title for a text field or the ID of an existing, same-named Release option for a selection field. Results are sorted by item ID.

Every item must have exactly one assignment. Missing, extra, duplicate, stale or unknown assignments fail, as do duplicate milestone IDs or titles, missing Release fields, type mismatches, and missing or stale options. A milestone title must be part of the expected Release definition. The helper never creates options or interprets an unknown value as a request to clear the field. A refreshed call uses only IDs in its new observation; old milestone identities do not carry over.

This is a pure proposal helper. The caller remains responsible for approval, item membership, observation freshness and provenance, authorization, and any separately implemented write and readback flow. It performs no remote reads or writes and makes no schema choice.
