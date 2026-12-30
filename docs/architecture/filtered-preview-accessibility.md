# Filtered preview accessibility coverage

`apps/web/test/filtered-preview-accessibility.test.tsx` runs axe-core in jsdom
against the planning and audit preview query states that are not represented by
the default preview audit. Synthetic planning states cover the retained approved
draft, an unavailable version and the current draft with its recorded coverage
gap. Synthetic audit states cover a narrowed result, no matching events and a
malformed time filter. Each case checks the rendered state before running axe.

The tests also check that planning navigation landmarks have accessible names,
that audit inputs and selects have associated labels, and that every visible
audit fragment link points to exactly one ID in the filtered document. The axe
configuration follows the existing preview coverage and disables color contrast
because jsdom has no layout or canvas.

Browser rendering and contrast checks, plus manual keyboard navigation and focus
checks, remain open. They require a real browser and a person; this automated
suite does not claim them complete or approve a design.
