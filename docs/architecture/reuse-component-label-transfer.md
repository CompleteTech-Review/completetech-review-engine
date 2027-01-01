# REUSE coverage after a component reassignment

`evaluateReuseComponentLabelTransfer` compares two caller-supplied snapshots
in `@ctr/evidence`. It complements the [single-inventory component join](reuse-component-coverage.md)
and [declaration scope comparison](reuse-declaration-scope.md). The helper is
internal and has no package entry-point export.

For example, a file in package `alpha` at `src/shared.ts` leaves `editor` and
joins `viewer`. The file revision and path stay the same. A declaration that
matches this path only in `editor` no longer applies. If no other declaration
applies, the diagnostic identifies both components and the former declaration.
A matching `viewer` declaration, a repository declaration that still matches,
or coverage through a retained shared component prevents that diagnostic.

## Input contract

Pass `{ before, after }` for the same repository. Each snapshot contains
`files`, `declarations`, `complete` and [tool provenance](reuse-file-coverage.md).

- Each file supplies `{ packageId, path, fileId, components }`. The pair
  `(packageId, path)` identifies a location. The caller supplies a stable
  revision identity in `fileId` that changes with content. Identical revisions
  may occur at different locations. Paths are exact, case-sensitive, normalized
  package-relative POSIX paths.
- `components` lists all simultaneous memberships for this file. An empty list
  records an unknown assignment. If the caller only knows several possible
  assignments, supply an empty list until the membership is established.
- Each declaration supplies `{ packageId, id, scope, matchedPaths }`. Expand
  path matches per package before calling. A `repository` declaration applies
  to every listed path in that package regardless of membership. Supply a row
  for each package it matches. A `component` declaration also requires a
  `component` name that occurs in the file's membership. Declaration IDs and
  component names are local to a package. Matches outside the supplied file
  list do not create files.
- Set `complete` only when the file inventory, memberships, declaration list
  and path expansions are complete. Each side supplies its own
  `{ origin, tool, version }`. Both origins must be `executed` to reach
  `static_tool`. Either `caller_claimed` or `model_inferred` limits the result
  to `model_inferred`. The helper retains both assertions without verifying them.

## Results and uncertainty

A confirmed transfer requires the same package, path and revision, at least
one departed membership and at least one new membership. Every applicable
declaration counts once. Output rows retain the sorted component names and
applicable declaration references on each side.

| Status                 | Meaning                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| `newly_uncovered`      | At least one declaration applied before and none apply after. Emits `component-transfer-uncovered`. |
| `still_covered`        | At least one declaration applies on each side, even if the references change.                       |
| `previously_uncovered` | No declaration applied before, so the transfer cannot establish a loss.                             |
| `uncertain`            | A partial inventory or unknown assignment prevents a confirmed comparison.                          |

If either snapshot is partial, candidate locations receive `partial-inventory`.
A row absent from a partial side has `null` coverage on that side. With complete
snapshots, an empty membership receives `unknown-assignment` only for that file.
Uncertainty makes the overall result incomplete and never increments the loss count.

Rows and diagnostics use UTF-16 code-unit order by package and path. The
first 200 diagnostics are returned with exact totals, a truncation flag and
the full file results. Each snapshot accepts up to 10,000 files, 1,000 distinct
package-qualified components, 10,000 assignments, 5,000 declarations and 20,000
path matches. Identifiers and provenance fields allow 256 UTF-16 units each,
paths 1,024 and all file and declaration text fields together 1,000,000 across
both snapshots. Malformed or sparse input, repeated locations, repeated
memberships, duplicate declaration IDs within a package and duplicate paths
within a declaration throw `ReuseCoverageError`.

## Unsupported cases

The comparison skips known additions, removals, moves, content changes and
membership changes that only add or only remove labels. It cannot establish
why a declaration stopped applying if declarations also changed. Callers must
resolve precedence and supply applicable metadata declarations. The helper
does not parse headers, distinguish license from copyright fields, expand
globs, infer ownership, read files or run scanners. A loss describes only
the supplied declaration coverage. It carries no legal, policy or release
judgment.
