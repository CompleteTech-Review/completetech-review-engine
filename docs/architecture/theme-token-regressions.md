# Theme token regression comparison

`compareThemeTokenReferences` compares caller-supplied before and head snapshots
using a stable, unique `usageId` for each usage. Theme and token key identify what
the usage refers to; file and line are locations and may change. A moved diagnostic
with the same failure code and reference remains preexisting and carries both the
before and head diagnostics. A head missing reference or alias cycle that was not
present for the same usage is reported as new, with its head location and failure
reference. A changed theme or key is evaluated as a changed usage: a head missing
reference or alias cycle that was not present for the same usage is new. A head
unknown theme or unknown reference is unresolved, as is a diagnostic whose state is
unknown.

Unknown themes and incomplete theme inventories are listed separately. Diagnostics
whose head state is unknown are marked unresolved; neither uncertainty nor a
missing before usage can establish that a prior issue was resolved. Duplicate usage
IDs are rejected. Results and diagnostics are deterministic; the existing validator
limits apply to each snapshot, and comparison adds no unbounded inventory.

The result declares a `static_tool` evidence ceiling, conditional on independently
authenticated inputs and trusted execution. It is offline code evidence only. The
snapshots are caller supplied; this helper does not extract stylesheets, establish
inventory completeness, invoke a sandbox, or integrate a live VisualGuard tool
pipeline. It makes no claims about stylesheet parsing, rendering, screenshots,
visual correctness, or visual testing. Tool pinning, sandbox execution and evidence
ingestion remain open for their runtime owners.
