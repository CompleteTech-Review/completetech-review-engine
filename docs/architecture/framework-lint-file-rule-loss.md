# Framework lint rule loss on retained files

`compareFrameworkLintFileRuleLoss` compares two caller-supplied effective ESLint
configurations inside `@ctr/evidence`. If an override moves `react/jsx-key`
from `A.tsx` to `B.tsx`, both files still exist and the rule count stays at one.
The helper reports a loss on `A.tsx`. The existing
[option comparison](framework-rule-option-drift.md) skips one-sided entries.

## Inputs and trust

For each revision, the caller supplies a complete inventory of framework files
(`inventoryComplete: true`), a separate extraction status for each file, the
effective `FrameworkRuleOptionEntry` rows, canonical platform plugin pins and
the evidence origin. A `complete` file can have zero rules. Use `unavailable`
for skipped, failed or partial extraction, even when some rows are present.
Only paths present on both sides participate. Paths are repository-relative,
with one leading `./` normalized. Renames count as deletion and addition.

Both sides must pass [trusted rule selection](framework-rule-selection.md)
before comparison. A fork uses the platform inventory and matching execution
namespace and reference, even when the repository has an identically named
configuration. A same-repository snapshot may use a trusted repository
configuration. References may differ across revisions. The caller must bind
both snapshots, platform pins, execution fixtures and aliases to the authorized
revisions and selected configurations independently of pull request content.

Use canonical exact rule IDs in the trusted inventory. Optional trusted
`aliases` map a local namespace directly to a pinned plugin. For example,
`{ alias: 'ui', plugin: 'react' }` maps `ui/jsx-key` to `react/jsx-key`.
The entry plugin and the namespace before the final slash must agree after
resolution. Alias chains, shadowing a pin and duplicate canonical entries are
invalid. Callers must resolve file-specific or ambiguous aliases upstream.

## Outcomes and limits

- Missing configuration, file, entry or pin inventories, an incomplete file
  list, or failed selection return `unavailable` with a side and reason.
- A retained file with unavailable extraction appears in `unavailableFiles`.
  A previously selected, enabled rule outside the new selection or with a
  missing or changed plugin pin appears in `excluded`. Either list makes the
  comparison `incomplete`. Other comparable losses remain visible.
- For comparable files and matching pins, a previously enabled rule
  (`warn`/1 or `error`/2) with no matching row is `removed`. A matching
  `off`/0 row is `explicit_off`. Changes between enabled severities retain
  coverage. Options are never read or returned.
- The helper reuses option drift limits of 2,000 files, entries, configuration
  records and IDs per rule set, 256 pins and aliases, and 512 UTF-16 units
  per file or identifier. Invalid paths, malformed rows, duplicates, sparse
  arrays and excess counts are rejected. Results are frozen and ordered by
  file, plugin and rule ID.

Only two independently attested `executed` origins yield `static_tool`.
Other comparisons stay at `model_inferred`. This offline helper cannot verify
completeness or provenance, establish why coverage changed, or show that lint
or tests passed. It loads no plugins or project configuration and changes no
sandbox, manifest, package entry point or UI. Live Tier 0 execution and
verification remain with the evidence and runtime owners for #505.
