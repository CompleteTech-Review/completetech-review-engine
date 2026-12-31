# ICU nested selector scope

`compareIcuNestedSelectorScope` compares two bounded, already parsed FormatJS
observations. Within each shared, unambiguous named `select` path, it compares
the immediate nested selector names and kinds under each shared branch key. A
selector moved from other shared branches (absent from all its original shared
branches in the target), or a changed kind for the same selector name in that
branch, produces `misplaced-nested-selector`. A copy whose original branch still
has the same selector and kind is not treated as a move. Diagnostics preserve
the message ID, containing branch path, target branch key, selector name and
kind, and target location. Sibling ordering does not affect results.

Select paths and branch labels are matched by their names and exact keys, not by
position. The check does not pair `plural` or `selectordinal` categories, whose
labels can vary by locale, and it does not descend through those branches to
make positional guesses. Outer select keys and branch labels must be unique;
duplicate keys make the result inconclusive. Selectors that have no matching
shared outer select path or no unambiguous shared branch key are not compared.

Unavailable or unsupported parses return an explicit inconclusive diagnostic.
Malformed or oversized observations throw. Bounds reuse `FORMATJS_PARITY_LIMITS`,
including a maximum nesting depth of 16 and a maximum of 20,000 diagnostics.
The result carries the `static_tool` evidence ceiling. This helper does not parse
message text, generate translations, render messages, or establish runtime
behavior, and it is not added to the package's public exports.
