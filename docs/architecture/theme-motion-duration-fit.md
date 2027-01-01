# Theme motion duration fit evidence

`compareThemeMotionDurationFit` compares caller supplied before and after inventories of normalized duration tokens. Each usage names a component, source file and line, token key, ordinary theme, and explicitly designated reduced motion theme. The comparator follows aliases within each theme and reports a source usage only when the reduced motion duration changes from no longer than ordinary to strictly longer.

Durations use nonnegative decimal strings with `ms` or `s` units. Values are compared exactly after conversion to milliseconds; zero and equivalent values in different units are preserved. Missing or incomplete themes, unresolved references, alias cycles, invalid or missing values, and unsupported units are returned as unassessed. Alias chains are limited to 64 hops, with bounded inventory, input size, usage count, and total resolution work.

Evidence is capped at `static_tool` and only reflects the supplied offline inventories and bindings. The result is not a runtime observation, a test claim, or an accessibility certification. Production wiring and policy defaults are outside this comparator.
