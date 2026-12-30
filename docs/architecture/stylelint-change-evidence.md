# Offline Stylelint change evidence

`mapStylelintChangeEvidence` projects caller-normalized Stylelint warnings and does
not invoke Stylelint, parse CSS, authenticate a run, or access a repository. Its
caller supplies an executed Stylelint tool pin at Tier 0, a reviewed file
inventory, changed-file ranges, and a report independently. The execution marker
is an assertion from the caller's trusted boundary; warning data cannot provide
or override the tool name, version, or tier.

The inventory must be complete for a report to produce diagnostics. A parse
failure remains `parse_failure`; an incomplete report or inventory remains
`incomplete`. Both have no diagnostics, so neither can be mistaken for a
successful run with zero warnings. A complete report with no warnings is a
successful empty static report. Warnings on paths outside the inventory are
marked `unreviewed_file`; they are never treated as reviewed changed-file
evidence. Reviewed warning ranges overlap changed lines inclusively, including
nested stylesheet paths. Exact duplicate rule and range observations collapse;
different rules at the same location remain distinct. Output ordering is stable.

Only rule identifiers and source coordinates are retained. CSS text, messages,
and other report metadata are omitted. Each diagnostic is Tier 0 `static_tool`
evidence; this adapter makes no claim about rendering, screenshots, or visual
regression testing. Inputs are bounded to 1,000 inventory paths and warnings,
with bounded identifiers, paths, and positive line and column coordinates.
Invalid inputs reject the entire call with a fixed message.

This internal adapter does not change the sandbox, tool manifests, shared exports,
or UI. Integration owners still need to bind the caller's executed pin, report,
reviewed inventory, and diff to the same review snapshot and verify that the
normalizer accurately represents Stylelint output. No execution or live
integration is implemented here.
