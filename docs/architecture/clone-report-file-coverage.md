# Offline jscpd report file coverage

`projectCloneReportFileCoverage` compares normalized jscpd clone pairs with a
caller-attested scan inventory and the changed-file list for one reviewed revision.
The caller supplies a pinned execution ID, checkout root, reviewed revision, the
inventory's matching execution ID/root/revision, changed files, and pairs. A missing
inventory returns `incomplete`; it never infers scan coverage from an empty report
or from the paths present in clone pairs.

The projection reports changed files that appear in at least one clone pair,
changed files present in the scan inventory with no clone pair, and changed files
omitted from that inventory in separate sorted lists. A pair between a changed file
and an unchanged file is retained. Both endpoints of every supplied pair must be in
the admitted inventory. Paths use the existing repository-relative POSIX rules;
normalized duplicate inventory paths are rejected, while reversed duplicate pairs
collapse deterministically. The projection accepts at most 5,000 inventory paths
and 2,000 pairs.

This is an internal offline projection. The caller attests that the inventory is
complete for the named execution and binds the execution, report, checkout root and
revision to the actual review. The helper does not run jscpd, authenticate execution
identity, verify the inventory's truth or completeness, parse a raw report, change
clone thresholds, or connect to live ingestion. Owners must provide those bindings
and any runner integration. A complete result describes only the supplied inventory
and report.
