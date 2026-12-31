# FormatJS translation source replay

`compareFormatJsTranslationSourceReplay` composes the bounded translation key drift
and placeholder parity comparators over caller supplied source and per-locale target
inventories. Each locale result retains both comparator outputs, then joins individual
records by locale, message ID, and source or target location. Identical IDs in separate
locales remain separate observations. A location mismatch is structurally incompatible
evidence and cannot be used to certify a pair.

The summary keeps source revision (`current`, `stale`, or `unavailable`) separate from
placeholder parity (`compatible`, `incompatible`, or `unavailable`). `current-compatible`
requires a matching source digest, complete source and target inventories, parsed
observations on both sides, matching locations, and no placeholder differences. Missing
or incomplete digests, parser gaps, unsupported syntax, and incomplete inventories stay
unavailable. Stale revision and placeholder differences can both be present in the
independent comparator outputs.

Diagnostics contain IDs, locales, locations, digest values, argument names, kinds, and
bounded parser reasons; they never include default or translated message text. These
results establish only consistency of the supplied inventories. They do not prove that
the inventories came from a particular commit, that extraction or parsing ran correctly,
that a translation is linguistically sound, or that runtime rendering succeeds. No
translation, parser, catalog lookup, or external access is performed by this helper.
