# LocaleGuard final rerun evidence

`assessLocaleRerunEvidence` is an internal offline adapter. It accepts caller
supplied finding associations, scoped attempt inventories, and normalized
observations. A case binding includes the Playwright tool, locale and direction,
so a reused case name cannot join pseudo-localization and RTL evidence together.

Attempt inventories are grouped by case, tool, locale and direction. Each group
must contain every numbered attempt exactly once and agree on its final attempt
marker. Only the attested last attempt can contribute an observation. An earlier
failure therefore cannot promote a finding when its rerun passes or lacks an
observation. Different locales can resolve to different final attempt IDs.
Ambiguous associations and conflicting observations are withheld. Installation,
repository and head mismatches are rejected.

The adapter passes terminal results to `assessLocaleGuardEvidence`, preserving
its evidence ceilings and empty or incomplete snapshot wording. The card and
summary messages remain aligned. The helper does not execute browsers, upload
reports, authenticate caller data, establish inventory completeness, or verify
that an association is true. Callers must authorize associations and provide a
complete, current-head inventory. Customer CI integration and live publication
remain open.
