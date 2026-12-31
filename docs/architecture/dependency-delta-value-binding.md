# Dependency delta value binding

`normalizeDependencyReviewDelta` reads each trusted binding, input envelope and change field once into an explicit local snapshot before validating, deduplicating, sorting and returning the normalized graph. It no longer spreads the caller's `trusted` binding object or re-reads change properties after validation.

## Normalized field list

Top-level result (frozen):

- `validatorVersion` — schema version constant (`DEPENDENCY_REVIEW_DELTA_VERSION`)
- `binding` — frozen binding object with only the three verified fields
- `complete` — boolean completeness flag carried from `input.complete`
- `changes` — frozen array of frozen normalized change records

`binding` fields (frozen):

- `repository` — validated `owner/repo` string (max 256 characters)
- `baseSha` — validated 40-character lowercase hexadecimal commit SHA
- `headSha` — validated 40-character lowercase hexadecimal commit SHA

Each entry in `changes` (frozen):

- `packageName` — validated package token (max 512 characters; optional leading `@`)
- `ecosystem` — validated ecosystem identifier (max 64 characters)
- `manifest` — validated relative manifest path (max 1024 characters; no leading `/`, `\`, empty, `.` or `..` segments)
- `action` — `'added'` or `'removed'`
- `version` — validated version token (max 256 characters)
- `source` — validated source attribution token (max 512 characters)

## Behavior guarantees

- Extra own properties on `trusted`, `input`, `input.binding` and change records are never copied into the returned graph.
- Properties backed by getters that change on repeated reads are read once; validation, identity deduplication, conflict detection and output construction all use that single snapshot.
- Existing conflict detection, completeness preservation, deterministic ordering and the 10,000-record size limit are unchanged.
- The returned object, `binding`, `changes` array and every change record are frozen with `Object.freeze`.

## Scope

This change is strictly offline value binding inside `normalizeDependencyReviewDelta`. It does not add network access, package resolution or advisory analysis.
