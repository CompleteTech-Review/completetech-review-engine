# Offline protobuf enum reservations

`diffProtobufEnumReservations` compares caller-normalized enum inventories and
reports a newly declared value in a retained enum when its number or name was
reserved in the before descriptor. Enum identity is the exact fully qualified
name, without a leading dot. Enums and messages occupy separate protobuf
namespaces; this comparator accepts only enum descriptors, so a message with
the same full name cannot collide with an enum.

Number ranges are signed 32-bit integer pairs with inclusive `start` and `end`
endpoints. Reversed, out-of-domain, or overlapping ranges are rejected. A value
alias is accepted: distinct value names may share a number. Value names and
reserved names must each be unique in their respective lists. A name match and
a number match are reported independently, so a value reusing both can produce
two diagnostics. A reserved name is considered reused only when that name is
newly declared. A reserved number is considered reused for a newly named value
or when an existing name changes to that reserved number; unchanged values do
not produce findings. Reordering descriptors, values, and ranges does not
change the output.

The accepted subset is deliberately bounded: at most 1,000 enums and 10,000
values, reserved ranges, and reserved names per inventory; valid protobuf-style
identifier names; enum value numbers in `-2147483648..2147483647`; optional
`incomplete` flags; and optional `{ file, line }` source references using
repository-relative paths. Unknown fields are ignored. Duplicate enum names,
duplicate value or reservation names, sparse arrays, malformed sources, and
invalid ranges are rejected with `invalid normalized input`. Only complete
inventories and complete retained enum descriptors can produce a clean result;
incomplete or unknown coverage is inconclusive and suppresses reuse findings.
Added or removed enum descriptors are outside this retained-enum comparison.

Observations use `static_tool` as an offline evidence ceiling. Callers must
authenticate and bind both inventories to revisions. This helper does not parse
`.proto` files, resolve imports, invoke `buf`, generate bindings, or claim an
observed release failure. Extraction, release policy, package exports, and UI
integration remain outside its scope.
