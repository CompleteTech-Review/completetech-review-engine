# Restic source mount boundaries (RecoveryGuard)

`reviewResticSourceMountBoundaries` compares explicitly required sources with
caller-normalized restic declarations across base and head inventories. A
requirement is scoped by repository, host, and backup job. The checker reports a
source when it was covered before and a changed resolved filesystem identity
places it beyond a head declaration's `oneFileSystem` boundary.

## Contract

- Requirements are explicit and unique by `(repository, host, job, requirement)`.
  The checker never derives required coverage from configured roots.
- Roots and required sources use normalized absolute POSIX paths. Containment
  follows path segment boundaries, so `/srv/data` does not match `/srv/database`.
- Every included root carries its caller-resolved filesystem identity, or `null`
  when mount information is incomplete. Coverage is determined by the nearest
  included root containing the source: a nested root independently included by the
  job supplies coverage for its subtree only when its filesystem identity matches
  the requirement. When `oneFileSystem` is enabled, the nearest root on another
  filesystem cuts off its ancestors unless a still more specific matching root
  independently includes the source. When it is disabled, any containing root
  covers the source across filesystem boundaries, and a mismatching nested root
  does not mask a matching ancestor.
- Jobs are matched by exact `(repositoryId, hostId, jobId)`. Identical paths and
  job names on separate hosts or repositories remain independent.
- Findings identify the affected requirement and the head configuration file and
  line. Missing head jobs in incomplete inventories and unresolved filesystem
  identities are reported as `unknown`.
- Inputs are bounded (1,000 requirements/jobs/roots and 10,000 root references),
  validated without echoing values, never mutated, and outputs are sorted
  deterministically. Reports carry `model_inferred` evidence.

## Evidence limits

The helper only compares supplied declarations and resolved identities. It does
not inspect a filesystem, resolve mounts, execute restic, establish that a backup
ran, or infer restore success. Live normalization, provenance, tool execution,
package exports, and runtime wiring remain outside this private module.
