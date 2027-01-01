# Offline token alias type mismatch detection

`findTokenAliasTypeMismatches` is an internal `@ctr/evidence` helper that detects
newly incompatible typed design-token aliases between `before` and `after` theme
snapshots, even when every referenced token name still exists.

## Supported input subset

Inputs follow the `validateDesignTokenReferences` conventions:

- `before` and `after`: inventories containing unique themes scoped by exact,
  case-sensitive `name`.
- Each theme declares a `file` label, a `complete` boolean flag, and unique `tokens`.
- Each token declares a unique exact `key`, optional explicit whole-value `alias`
  (pointing to another exact key in the same theme), optional caller-resolved `type`
  (expected type on an alias token, effective type on a terminal token), and
  optional source coordinates (`file`, positive safe integer `line`).

Only themes that exist and have `complete: true` in both `before` and `after` are
compared. Aliases without an expected `type` are skipped. No CSS parsing, fallback
evaluation, cross-theme aliases, unit conversions, contrast judgments, or token
values are inferred or accepted. Extra properties such as token values are ignored
and never disclosed.

## Resolution and diagnostics

Within each complete theme snapshot, the helper follows explicit `alias` references
iteratively to a terminal token with a known effective `type`, reusing resolved
suffixes via a per-theme cache.

- If an alias's resolved terminal type differs from its caller-resolved expected
  type in `after`, and the same `(theme, key)` pair was not already mismatched in
  `before`, a `new-alias-type-mismatch` diagnostic is emitted.
- Indirect changes (for example, retargeting a shared intermediate token) report
  every affected typed alias consumer with its full resolved `path`, `terminalKey`,
  `expectedType`, `actualType`, theme file, and source coordinates.
- Compatible retargeting (different terminal key with the same effective type)
  produces no diagnostic.
- Unknown terminal types, dangling references, and alias cycles are ignored for
  type-mismatch reporting.
- Diagnostics are sorted deterministically by theme, file, line, key, alias,
  terminal key, expected type, and actual type. Input order does not affect output,
  and input objects are never mutated.

## Input and resource limits

- At most 500 themes per snapshot.
- At most 20,000 total tokens per snapshot.
- At most 1,024 characters per label or type string (non-empty after trim).
- At most 1,000,000 total label and type characters.
- At most 1,000,000 combined resolution steps.
- At most 1,024 alias chain depth.
- At most 5,000 emitted diagnostics.

Malformed, duplicate, or oversized inputs throw without producing partial results.
The helper performs no I/O.

## Evidence ceiling and limitations

Diagnostics carry `evidenceLevel: 'static_tool'` and `visualTestingClaimed: false`.
They are raw offline static diagnostics, not VisualGuard findings or provenance. The
existing VisualGuard model finding contract remains capped at `model_inferred`. Shared
exports, runtime wiring, and evidence ceilings remain unchanged. This helper does not
assert that Stylelint, rendering, screenshots, visual checks, live review, or
sandboxed tools ran.

Runtime integration, pinned tool-pack invocation, authentication of input snapshots,
and verification of completeness remain open for the runtime and tool-pack owners.
