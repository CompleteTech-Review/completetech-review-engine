# Offline design token type delta

`compareDesignTokenTypes` is an internal `@ctr/evidence` helper that detects newly
introduced type mismatches where a design token still resolves in both `before` and
`after` complete theme inventories, but its terminal declared type no longer matches
the usage's expected type.

Each revision provides theme inventories scoped by exact, case-sensitive theme name.
Each theme declares a unique name, file label, completeness flag and unique token keys.
A token is either a terminal definition with an optional caller-normalized `type`, or an
alias pointing to another exact key in the same theme. Alias chains follow the same
same-theme reference semantics as `validateDesignTokenReferences`; intermediate alias
types are ignored in favor of the resolved terminal token's `type`.

Each usage supplies a theme, changed file, positive integer line, token key and
caller-normalized `expectedType`. Identical coordinates with the same `expectedType`
are deduplicated; conflicting `expectedType` values at the same `(theme, file, line, key)`
throw. Output diagnostics are sorted deterministically by coordinate independent of
input order.

A `type-mismatch-introduced` diagnostic is emitted only when:

- The usage's theme exists and is marked `complete: true` in both `before` and `after`.
- The token resolves without missing references or alias cycles in both revisions.
- Both resolved terminal tokens carry a declared `type`.
- `before.type === usage.expectedType` and `after.type !== usage.expectedType`.

Unchanged mismatches, resolved-to-matching changes, missing type information,
incomplete or unknown themes, broken references and alias cycles are outside this
comparison and do not produce diagnostics. Use `validateDesignTokenReferences` for
broken reference and cycle reporting. Rendering and CSS parsing are out of scope.

Diagnostics return only metadata and caller-normalized type labels (`theme`, `themeFile`,
`file`, `line`, `key`, `beforeTerminalKey`, `afterTerminalKey`, `expectedType`,
`beforeType`, `afterType`). Token values are never accepted in the contract, copied or
returned, and input objects are never mutated.

## Input limits

- At most 500 themes per revision (`before` and `after`).
- At most 20,000 total tokens per revision.
- At most 5,000 usages.
- At most 1,024 characters per label or type string (must be non-empty after trim).
- At most 1,000,000 total label and type characters across the input.
- At most 1,000,000 combined alias resolution steps across both revisions.

Malformed, duplicate, conflicting or oversized inputs throw without producing partial
results. The helper performs no I/O.

## Evidence ceiling

This helper returns raw diagnostics, not VisualGuard findings or provenance, and does
not assign an evidence level. The existing VisualGuard model finding contract remains
capped at `model_inferred`. A trusted runtime must authenticate and bind the inputs,
verify inventory completeness, execute the pinned helper offline or in a sandbox, and
correlate results before mapping independent evidence to at most `static_tool`. Report
data alone cannot assert provenance or imply that Stylelint, rendering, visual checks,
or sandboxed tools ran.
