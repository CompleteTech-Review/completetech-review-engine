# DocSmith offline Markdown file baseline

`composeDocSmithFileBaseline` joins the existing markdownlint normalizer and
Vale projector over one caller-admitted, canonical changed Markdown inventory.
Each tool carries independent execution metadata and a status for every
inventory path. The result shows each file's reviewed, skipped or failed state
for both tools, alongside each normalizer's diagnostic projection and whole-run
status.

Markdownlint rule IDs and Vale check IDs, Vale severity, paths, lines, and
changed-line classifications are retained. Distinct rules at one location stay
distinct. Diagnostics are matched only to the shared inventory; a path outside
it is rejected. Missing inventory is reported as unavailable. Completed runs
with skipped or failed files remain incomplete, and failed executions remain
failed. For a partial markdownlint run, accepted results from reviewed files can
remain visible, but its projected status and coverage are unavailable. Empty
diagnostics mean clean only when execution completed and the entire admitted
inventory was reviewed by that tool.

This is an internal offline composition helper. It runs neither executable,
parses neither raw report format, reads no repository files, admits no files
itself, and does not establish that inventory, provenance, or reports belong to
the same authenticated revision. The caller must provide trusted execution
metadata and the admitted snapshot. It does not change internal link checking,
external execution, publication, or the DocSmith manifest and UI.
