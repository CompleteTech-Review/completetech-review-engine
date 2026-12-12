# Read-only permission snapshot

This value contract is part of #285 (`CTR-E03-F05-T02`). The API and dashboard
can share it through `@ctr/core`.

Each snapshot belongs to one tenant, authenticated session, GitHub user, app
namespace and GitHub App ID. A ready snapshot contains the local repository and
installation UUID pairs from the server's observation. It has at most one
installation binding per repository in that app scope. Its timestamps use Unix
milliseconds, with the observation time inclusive and expiry exclusive. An
unavailable snapshot carries the scope alone. A ready snapshot may contain an
empty list when the observation succeeds and finds no repositories.

Parse the current server-resolved value with `PermissionSnapshotSchema`. The
schema copies and freezes the scope, repository pairs, list and snapshot. A
refresh publishes a new value. Treat a missing or invalid observation as
unavailable. On refresh failure the producer must publish unavailable for that
scope instead of serving a prior observation. Pass the current snapshot, an
independently verified scope and the server's current time to
`permissionSnapshotRepositories`. Use the returned pairs to limit the read
query. An empty result means there are no readable pairs. Keep the existing
authentication, membership, app binding and query authorization checks in place.

The production producer, source of truth, maximum age, refresh scheduling,
replacement ordering and dashboard query wiring remain open. They need an
approved policy and integration evidence before this can satisfy #285 or supply
the #632 tenant switcher. This value carries no write or billing authority.
