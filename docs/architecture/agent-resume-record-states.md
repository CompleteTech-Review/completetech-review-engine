# Per-agent check resume record states

`planAgentCheckResume` validates both check identity and lifecycle evidence before
confirming an attempted per-agent create. A create confirmation must be `queued`
with a null conclusion. A complete inventory may show that same check advanced to
`in_progress` with no conclusion, or `completed` with one of the supported check
conclusions. Inventory evidence that moves backward from a prior confirmation is
contradictory.

Queued or in-progress records with conclusions, completed records without a
recognized conclusion, unknown statuses, and conflicting terminal conclusions are
malformed or contradictory. Their agents remain unresolved and are never included
in the create remainder. Matching names, head SHAs, external IDs, details URLs and
numeric IDs are still required. Duplicate identities and ID collisions remain
unresolved as well.

The caller passes only `remainingSpecialists` to `createPerAgentChecks`. Disabled
creation still produces no work, and skipped, failed and missing specialists are
excluded. Offline tests use local records and a recording writer; they do not
verify live GitHub inventory completeness, remote lifecycle behavior, durable
coordination, or eventual consistency. Callers must supply a genuinely complete
inventory and reconcile unresolved evidence outside the automatic create path.
