# Theme typeface weight coverage

`compareThemeTypefaceWeightCoverage` is an internal offline `@ctr/evidence` helper
for comparing exact declared font-face weight coverage of caller-normalized token
usages across two inventories. Each usage carries its resolved family, style and
weight, token and source location for both revisions. The after-side theme can differ
from the before-side theme to represent an override.

Coverage requires an exact family and style match in the usage's own theme, plus
either an exact declared static weight or a weight inside an inclusive variable
range. Different styles and themes never provide coverage. A diagnostic appears only
when a previously covered usage is uncovered after the change. It includes that
usage and changed face identities relevant to the lost coverage; it includes the
token identity when the resolved token request or theme changed. Removing one face
does not report a loss while another face still covers the request.

Missing resolved family data and unknown or incomplete inventories/themes are listed
as unresolved and do not produce coverage claims. Results are sorted deterministically.
Malformed, duplicate and oversized inputs throw without partial results.

Coverage reflects only the exact face declarations supplied by the caller. It does
not predict browser font matching or synthetic bolding/weight selection. The helper
does not download fonts, execute CSS, inspect rendered output, or expose a package
public export.
