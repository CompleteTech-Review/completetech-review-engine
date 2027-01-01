# LocaleGuard Playwright case links

`assessLocalePlaywrightCaseLinks` joins already normalized Playwright cases to
independently authorized LocaleGuard finding associations before calling
`assessLocaleGuardEvidence`. A case is identified by the tuple `(project,
suite, caseId)`. Titles are deliberately absent from the join. Both cases and
associations must carry the authorized installation, repository and head; a
mismatch is rejected before assessment.

Associations must be authorized and match the requested finding, locale and
direction. A joined case promotes evidence only when its status is `failed` and
its trusted classification is `locale-guard-reproduction`. Generic failures,
passed or skipped cases, unclassified results and cases without a matching
association do not promote a finding. Multiple rows for one case key are
reported as ambiguous and cannot promote evidence, including a failed attempt
followed by an unresolved retry. Incomplete snapshots retain the evaluator's
incomplete wording while any independently matched reproduction can still be
reported. Existing evidence references and missing-evidence wording come from
`assessLocaleGuardEvidence` unchanged.

This is an offline projection over trusted, normalized inputs. It does not
install Playwright, access a network, ingest traces or authenticate CI reports.
The caller must authorize scope and associations, verify provenance and current
head, trust the reproduction classification, and establish snapshot
completeness. No customer CI integration or live authorization is demonstrated.
