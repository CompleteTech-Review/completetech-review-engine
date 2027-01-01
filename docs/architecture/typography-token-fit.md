# Typography token fit comparison

`compareTypographyTokenFit` compares caller supplied observations from two snapshots. Each observation is identified by a stable unique ID and names a theme, text style, and explicit minimum line-height ratio. It accepts a unitless line-height multiplier directly, or divides an absolute line-height by font size when the units match. It reports only an observation that met the same declared minimum before and falls below it after.

Font size and line height carry source file and line evidence. Unresolved aliases, mixed units (which may require layout context), invalid values, unknown themes, and observations in incomplete theme inventories are unresolved; incomplete themes are also listed once per side and theme. Duplicate observation IDs and duplicate themes are rejected. Numeric values are finite, positive, and capped, and all results are sorted deterministically.

The comparator uses only the values and evidence supplied by its caller. It does not resolve aliases, infer a default accessibility threshold, parse source files, establish inventory completeness, or claim visual rendering or visual accessibility. Inputs, theme completeness and the declared minimum remain the responsibility of the caller.
