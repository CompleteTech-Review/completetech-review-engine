# Framework lint override precedence

`compareFrameworkLintOverridePrecedence` identifies effective ESLint framework
rule changes caused solely by reordering matched configuration blocks between
two trusted configuration snapshots. It is internal to `@ctr/evidence`, is not
re-exported from the package entrypoint, and registers no tools.

## Selection and trust model

Both snapshots resolve their selected rule IDs and configuration source through
`selectFrameworkLintRules`. On a fork, `selectToolConfigSource` selects the
platform configuration reference and ignores repository references, so
repository-only rule IDs are skipped. If either snapshot cannot resolve its
configuration source or is missing per-file match data (including a file present
on only one side), the comparator returns `unavailable` with the failing side
and reason.

Results carry `source: 'static_tool'` and `evidenceLevel: 'static_tool'` and
do not imply that runtime tests, drills, or load tests ran.

## Supported profile and limitations

- Callers supply normalized per-file ordered block IDs and complete explicit
  rule settings per block. The last applicable declaration wins.
- The comparator never evaluates globs, loads configuration code, or runs
  ESLint.
- Block membership, per-block rule declarations (within the selected rule set),
  and per-file matched block membership must be identical across both snapshots;
  otherwise the result is `not_reorder_only`.
- Equivalent winning settings (such as `1` vs `'warn'` or reordered object
  keys) are counted as `equivalentWinnerChangeCount` and not reported as
  effective rule changes.
- Excluded files (`excluded: true`) are recorded in `excludedFiles` and not
  evaluated.
- Unsupported or bounded option values (depth, node, size, non-finite numbers,
  sparse arrays, circular references, non-plain objects) mark the result
  `incomplete` with block/rule attribution and never copy raw option values.
- Omitted `options` are distinguished from explicit `null`.
- Duplicate block IDs, duplicate rule declarations within a block, duplicate
  file paths, duplicate matched block IDs for a file, unknown block IDs, and
  invalid identifiers are rejected.

## Rollback

Because the module is internal, pure, and not re-exported or wired into tool
registration, rollback consists of reverting the added source file, test file,
architecture note, and changeset.
