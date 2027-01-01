# Offline design token contrast delta

`compareDesignTokenContrastDelta` compares explicit foreground/background token pairs
across two caller-provided theme snapshots. Each usage supplies its own minimum ratio
and source location. Theme names are exact and case-sensitive; `afterTheme` may select
a different named theme for the later snapshot. Alias chains resolve within their
snapshot theme.

The caller supplies terminal colors as sRGB channel values from 0 through 1. Missing
alpha means opaque; alpha equal to one is accepted. Other alpha values are unresolved
because this check does not composite colors. Gradients, unresolved aliases, missing
pair members, unknown themes and incomplete snapshots also remain unresolved. Snapshot
completeness is caller asserted. The check does not parse CSS, resolve aliases from
source files, or infer foreground/background roles.

For each channel `c`, the helper applies the standard sRGB transfer function: `c / 12.92`
when `c <= 0.04045`, otherwise `((c + 0.055) / 1.055) ** 2.4`. Relative luminance uses
the coefficients 0.2126, 0.7152 and 0.0722. Contrast is `(Lhigh + 0.05) / (Llow + 0.05)`.
Ratios are compared without rounding. A `contrast-regressed` result is emitted only
when the before pair meets or exceeds the usage's threshold and the after pair is below
that same threshold in the corresponding usage comparison. Existing failures and
unchanged passing pairs produce no regression.

Regression records include both ratios, the threshold, usage coordinate and each
resolved token's theme file and terminal key. Unresolved diagnostics identify snapshot
side and pair role. Input token values are caller-provided and retained only as numeric
channel values in resolved source details; input objects are not mutated.

This is a static delta check. It does not choose accessibility policy or minimum ratios,
render in a browser, account for state, imagery, blending or text size, or certify
accessibility. It produces raw diagnostics and does not map them to evidence levels.
Source of the color values and completeness assertion is the calling integration; the
usage source locations and thresholds are also supplied by that caller.
