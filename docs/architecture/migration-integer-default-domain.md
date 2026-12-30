# Migration integer default domains

`compareMigrationIntegerDefaultDomains` is an internal, offline check over
caller-normalized integer inventories. It uses
`compareMigrationIntegerRanges` to find retained columns whose supported integer
domain becomes narrower, including explicit one-to-one renames in the same
schema and table.

For those candidates, it reports `integer-default-out-of-domain` only when both
sides provide the same literal integer value and that value fits the prior
domain but not the destination domain. Decimal values are compared with
`BigInt`, so signed and unsigned 64-bit boundaries remain exact. Widening,
changed defaults and defaults already outside the prior domain do not produce a
proven invalid-default finding.

Missing default metadata, expression defaults, unsupported integer domains,
unsupported literal formats, prior defaults outside their domain, and
incomplete inventories remain inconclusive. Inputs describe normalized default
values; the helper does not parse SQL, inspect stored rows, or claim that a
database rejected a migration. Provenance and caller-supplied migration source
references do not establish that an external tool ran.
