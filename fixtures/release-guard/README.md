# ReleaseGuard offline fixture

This Node.js 24 fixture checks fictional Widget releases using normalized API,
package export, and schema snapshots. Run the acceptance cases from this directory
with Node’s built-in test runner.

```bash
node --test release-guard.test.mjs
```

`checkRelease(previous, candidate, migrationNote)` takes two snapshots. Each has
a stable `MAJOR.MINOR.PATCH` version at or above `1.0.0`, `api` and `exports` maps
of names to descriptor strings, and a `schema` map of names to `{ type, required }`
records. Versions must move forward. A compatible fix needs at least a patch, a
compatible addition needs at least a minor, and a break needs a major.

The fixture treats removals, changes to existing descriptors, and new required
schema fields as breaks. Additions of API names, exports, and optional schema
fields are compatible under this simplified comparison.

A breaking candidate needs a structured migration note with exact `from` and `to`
versions. Its `entries` must provide one entry for every breaking `surface` and
`target`, with nonblank `impact`, `steps`, and `rollback`. The tests check that
these fields are present. Semantic review of the instructions belongs to the
normal review process.

`accepted` and `revisions_required` describe this mock check. Every result reports
`offline_mock`, Tier 0, `static_tool`, and `customerCi: 'absent'`. The fixture uses
only Node’s standard library and in-memory snapshots.

The fixture follows the version bump rules in `docs/releases.md`, the ReleaseGuard
catalog entry in `packages/core/src/agent-catalog.ts`, and the evidence ceiling in
[issue #130](https://github.com/CompleteTech-Review/completetech-review-engine/issues/130).
The migration-note shape is specific to the fixture. The real manifest, rubric,
tool runs, enhanced CI evidence, and evaluation floor are tracked by #130’s open
children. Any publication follows the normal review and signing path.
