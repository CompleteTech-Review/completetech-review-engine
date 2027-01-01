# ICU number scale parity

`compareIcuNumberScaleParity` compares effective scaling metadata for already
parsed ICU number arguments. It matches message IDs, argument names, and full
enclosing selector paths, retains both source locations, and reports with the
`static_tool` evidence ceiling. The helper is internal and performs no parsing,
formatting, network access, or currency conversion.

An omitted formatting record or skeleton means the default multiplier `1`.
Skeleton `percent` and `permille` contribute multipliers `100` and `1000`; one
explicit `scale/<positive-decimal>` multiplier may also be present and composes
multiplicatively with either unit. Decimal factors are compared as integer
digits plus decimal precision, with trailing zeroes normalized exactly. Thus
`scale/1.2500` and `scale/1.25` are equivalent, and `percent` matches
`scale/0.01 percent`. Currency and other skeleton tokens do not change the
scale comparison, so a scale change is still found when currency is unchanged.

Only matching number occurrences are compared. Repeated uses at the same
argument and selector path are treated as a multiset, so ordering does not
change pairing. A malformed, zero, negative, repeated explicit scale, repeated
percent/permille unit, or factor with more than 18 fractional digits is
inconclusive. Existing FormatJS observation bounds apply: 5,000 messages and
IDs, 50,000 nodes, 16 nested levels, 1,000 arguments per list, 64 branches per
argument, 256 characters per skeleton, 1,000,000 inventory characters, and
20,000 diagnostics. The diagnostic includes both locations but no message
body.

This static check does not format live numbers, select locale conventions,
infer omitted parser metadata beyond the documented default, or apply exchange
rates. It establishes only parity of the explicitly represented numeric
magnitudes; it does not prove runtime behavior or that a scale is appropriate.
