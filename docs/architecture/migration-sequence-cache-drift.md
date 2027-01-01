# Migration sequence cache drift

`compareMigrationSequenceCacheDrift` compares caller-normalized before and
after sequence inventories and stays internal to `@ctr/evidence`. It reports
changed, explicitly normalized cache sizes for retained sequences.

## Identity and renames

Sequence identities are exact, case-sensitive `(schema, name)` tuples, so
sequences with the same name in different schemas remain separate. Renames are
caller-supplied and never inferred. Each rename must point to an existing
before and after entry, be one-to-one, and avoid colliding with an unrenamed
sequence at its target identity. Explicit cross-schema renames are supported.
Added and removed sequences do not produce resize findings.

## Reporting

An increase emits `sequence-cache-size-increase`; a decrease emits
`sequence-cache-size-decrease`. Each finding carries exact decimal before and
after cache sizes, their signed delta, and the corresponding before, after and
delta counts of values potentially held per allocating session. Cache sizes
are counted as values, not bytes. Equal explicit sizes produce no finding.

Cache size must be supplied as a positive canonical decimal integer string.
If either side omits the field for a retained sequence, the result is
inconclusive with `unknown-cache-size`. Omission does not imply a database
default. An incomplete inventory makes the entire comparison inconclusive.
Caller-provided source references are attached to each finding.

All counts and deltas use `BigInt` internally and are serialized as decimal
strings, so values beyond JavaScript's safe integer range remain exact.

## Validation and bounds

Inventories and rename lists accept at most 10,000 entries each. Identities and
cache-size strings are limited to 256 characters. Duplicate qualified
identities, malformed cache sizes, conflicting or duplicate mappings, and
oversized inputs throw. Source attribution follows the migration sequence step
contract: 1 to 100 unique relative path and line pairs, paths up to 512
characters, and positive safe-integer line numbers. Results sort by original
qualified identity; sources sort by path and line. Inputs are not mutated.

## Evidence limits

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`; it does not establish that a tool ran. The
caller is responsible for normalization, inventory completeness, rename
accuracy and source relevance. The helper does not parse or execute SQL, access
a database, infer a configured default, inspect allocated sequence state, or
claim that the reported per-session capacity will be fully occupied. It makes
no claim about gaps, ordering, lost rows or collision risk, and is not wired
into package exports, manifests, runtime execution or CI.
