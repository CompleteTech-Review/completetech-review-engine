# Static ARIA disabled control activation evidence

`evaluateAriaDisabledFocusActions` compares caller-normalized facts scoped by
document, UI state and control identity. It reports only when the same scope has
an explicit `aria-disabled="true"` observation and a named keyboard or pointer
activation the caller proves is unconditional. A focus observation by itself is
not activation: focusable disabled menu items and focus-only navigation do not
produce findings. Guarded handlers, unresolved delegation and native disabled
controls are excluded.

The caller must resolve document, state and control identity; establish the
attribute value; classify each action and its certainty; and bind the facts to
an authenticated static run. Conflicting claims for one normalized action make
the scoped control-state ambiguous and suppress its finding. Findings use the
activation source location and are retained only when that line is in the
caller-provided changed-line index. Rule and WCAG metadata come solely from the
existing versioned ARIA rule mapping.

The module executes no event handlers, parses no source, resolves no delegated
behavior and makes no runtime or browser claim. The result is capped at Tier 0
`static_tool` evidence. An unconditional classification is caller-proven static
evidence, not proof of runtime activation. The adapter owner must document how
it establishes certainty, state equivalence, and stable identities. No WCAG
criteria are inferred when the mapping does not provide them.
