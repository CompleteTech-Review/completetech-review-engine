# i18next key separator collisions

`findI18nextKeySeparatorCollisions` checks explicitly supplied, already decoded
locale and namespace resource trees against required lookup keys and the configured
`keySeparator`. With `.` configured, for example, the nested path `['menu', 'title']`
and literal property `['menu.title']` both map to `menu.title`; when the separator is
`false`, nested paths are not treated as addressable lookup keys. Custom separators
are joined literally, including empty path segments.

Each diagnostic retains its locale, namespace, affected required key, and all
matching source paths. Locale and namespace identity are never folded into a key or
parsed from it. Identical key spelling in different namespaces or locales therefore
does not create a cross-inventory collision. Duplicate required lookups are removed,
and diagnostics and source paths have deterministic ordering. An incomplete inventory
can still establish a collision from two paths it contains; absence from an incomplete
inventory is not interpreted as evidence of a collision or of uniqueness.

Trees are decoded plain objects with string leaves. Arrays, accessors, symbols,
cycles, and shared object references are rejected. Traversal follows locale resource
validation bounds: 20,000 nodes, 32 levels, one million total characters, and 100,000
characters per value, with bounded resource, key, label, and diagnostic counts. Empty
object property names are accepted so keys with empty separator segments are modeled
without normalization.

This is static structural evidence only and is capped at `static_tool`. It does not
run i18next, assume lookup precedence, parse namespace separators, or handle plural
and context suffixes. Callers must provide trustworthy locale, namespace, inventory
completeness, required-key, and separator inputs. It performs no I/O and is not
exported from the package entry point or wired into runtime/tool execution.
