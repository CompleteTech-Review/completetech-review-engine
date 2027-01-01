# Migration default text capacity

`analyzeMigrationDefaultTextCapacity` compares caller supplied, complete before
and after inventories and default observations for retained columns. It reports
when a decoded text literal that fit its previous explicit character capacity is
longer than the new explicit character capacity. This includes a narrowed column
with an unchanged default and a longer replacement default. A capacity increase
that accommodates a longer replacement remains silent.

Literal lengths count Unicode code points using JavaScript string iteration.
There is no trimming, normalization or grapheme clustering: supplementary
characters count once and combining sequences count once per code point. The
literal text is accepted only as caller supplied decoded data and is never
included in diagnostics. Diagnostics contain the before and after lengths and
capacities, column identity and sorted source locations.

Only retained columns with matching normalized family and explicit `characters`
units are compared. Byte-based units, missing columns, and changed families are
outside the comparison. A known after literal that exceeds the new capacity is
inconclusive when the prior literal or prior capacity is unknown. Computed and
unknown after defaults are ignored. These findings describe declared text length
relative to declared capacity; they do not establish whether a database truncates
or rejects an inserted value.

Both inventories must be complete. Inventories and observation lists are limited
to 10,000 entries; identifiers, family and unit strings to 256 characters;
decoded literal strings to 65,536 UTF-16 code units; and source references to
100 unique path and line pairs. Inputs are not mutated and the helper performs no
SQL parsing, execution or I/O. Provenance reports `validatorVersion: '1.0.0'`
and `maxEvidenceLevel: 'static_tool'`; this standalone helper is not integrated
into runtime or DataGuard execution, and no live database behavior is tested.
