# Offline release export pattern precedence

`compareReleaseExportPatternPrecedence` checks an explicit list of
`requestedSubpaths` for one package and one fixed `condition`. Supply `base` and
`head` inventories with the same `packageName`, an `inventoryComplete` flag and
flat mappings of `subpath`, `condition` and `targetPath`. Only the selected
condition participates. The caller supplies the effective mappings for that
selection, including any applicable defaults.

For example, suppose `./tools/*` maps to `./dist/*.js` in both inventories.
Adding `./tools/admin/*` mapped to `./private/*.js` changes the target of
`./tools/admin/edit` from `dist/admin/edit.js` to `private/edit.js`. Mapping
the new key to `null` excludes that request. Mapping it to `./dist/admin/*.js`
preserves the original target and produces no diagnostic.

## Selection and reporting

1. An exact key wins, including an exact exclusion. Otherwise a pattern must
   match both ends and capture at least one character. The longest prefix
   before the star wins, then the longest suffix. Mapping order is irrelevant.
2. Substitute the same literal capture, including nested segments, for every
   target star. Compare relative paths after stripping an optional leading `./`.
3. Require a non-null base winner whose key and normalized target template
   remain unchanged in head. The head winner must be a newly added key under
   the selected condition. This excludes removals, direct edits, simultaneous
   edits to the old mapping and newly exposed requests.
4. Report `retargeted` for a different path and `excluded` for a winning
   `null`. Changes are sorted by requested subpath and include the package,
   condition, both winning keys and both expanded targets.

## Bounds and unsupported inputs

Each inventory accepts up to 1,000 unique key and condition pairs. At most
1,000 unique requests and one condition keep the comparison below the
[coverage helper's](release-export-pattern-coverage.md) 5,000 request and
condition pairs. Package names are limited to 214 characters and condition
names to 64. Paths, including expanded targets, are limited to 512 characters.
Requests are `.` or concrete `./` subpaths. Keys can also contain one `*`.
Path segments accept ASCII letters, digits, dots, underscores, hyphens, `$`
and `&`. Empty, dot, parent and `node_modules` segments are rejected.

Malformed or duplicate inputs, mismatched packages, nested condition objects,
multiple key stars, target stars on exact keys and invalid or oversized paths
throw `invalid normalized input`. An incomplete inventory or a fallback array
under the selected condition makes the entire comparison `inconclusive`.
Only side-specific diagnostics are returned in that case. Array elements are
never inspected. Condition ordering and fallback selection are unsupported.

## Evidence and scope

Results carry a validator version and diagnostics have a `static_tool` evidence
ceiling. The caller must authenticate the inventories, bind them to revisions
and establish completeness. Exposure here means a declared non-null target.
The helper cannot establish that a file shipped, that imports work or that a
consumer broke. It never enumerates requests, reads installed packages,
invokes a resolver, loads package code or runs CI. It stays internal to
`@ctr/evidence` and leaves shared exports, the sandbox, UI and release policy
unchanged.
