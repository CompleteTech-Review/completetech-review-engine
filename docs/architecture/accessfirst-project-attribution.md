# AccessFirst Playwright project attribution

`assessAccessFirstPlaywrightProject` wraps the normalized offline
`assessAccessFirstPlaywrightJunit` adapter. The caller supplies the expected
Playwright project and a separately verified report-to-project inventory. Each
attribution row binds one report ID and project to the same installation,
repository, and immutable head as the normalized report inventory.
Attribution is caller evidence: `verified: true` records the caller's attestation
and does not authenticate the caller or establish that a CI report was genuine.
The report inventory's `complete` flag describes report discovery;
`attribution.complete` describes ownership-map coverage. A complete ownership map
must provide exactly one row for every uniquely identified report. Missing or
conflicting ownership in an incomplete map is left out of project evidence.

The wrapper validates the entire normalized report inventory before selecting a
project. A report with a mismatched installation, repository, or head fails even
when it belongs to a different project. Attribution rows must have the same scope
and reference a report in the inventory. Associations must reference an existing
report and case index before project filtering; the underlying adapter continues
to require a unique association and unique report/case identity and an exact
verified rule and target match.

Only a report ID that occurs once in the full inventory and has exactly one
verified ownership row for the expected project is considered. Reused report IDs
remain ambiguous across projects and cannot become unique by filtering. Duplicate
associations and duplicate case indexes also remain unusable under the underlying
adapter. Reports attributed to another project cannot promote a finding even if
their rule, target, and case index match.

When no report is attributed to the expected project, the card and summary
distinguish a wholly absent snapshot from available reports belonging to other
projects, incomplete project attribution, duplicate-ID ambiguity, and incomplete
report discovery. These messages do not infer that an unobserved project passed.

The wrapper preserves the AccessFirst evidence ceiling: a matching failed
keyboard, focus, or contrast test can raise evidence to `test_reproduced` when the
existing finding contract allows it. Playwright JUnit evidence never establishes
`runtime_verified`; existing stronger evidence remains unchanged. Passing cases
do not promote evidence. The wrapper does not parse XML or failure text, start a
browser, discover CI reports, or access GitHub. Tests use synthetic normalized
inventories only; they do not prove production report ownership or live CI
integration.
