# Offline OpenAPI header object serialization comparison

`compareOpenApiHeaderObjectSerialization` is an internal offline comparator in
`@ctr/evidence`. It reports effective `style` and `explode` changes for retained
inline object-valued request headers on matched `(path, method)` operations.
It complements the query-array comparator and does not compare query parameters.

The supported object schema is inline and flat: `type: 'object'`, a `properties`
object, and primitive property schemas whose only key is `type` (`string`,
`number`, `integer` or `boolean`). Serialization supports `style: 'simple'`;
omitted style defaults to `simple`, and omitted `explode` defaults to `false`.
The two effective forms are a comma-separated key/value list when `explode` is
false and comma-separated `key=value` pairs when it is true.

Path-level headers are inherited by operations. An operation declaration
overrides a path declaration with the same header name, compared without regard
to case. Operations still match by exact path and HTTP method. Duplicate header
names at either declaration level, parameter references, nested or unsupported
property schemas, and unsupported styles make the result inconclusive. Reserved
`Accept`, `Content-Type` and `Authorization` headers are ignored at either
level. Other non-object headers and query parameters do not participate.

Changed headers produce deterministic `static_tool` diagnostics containing the
path, method, current header spelling and effective serialization settings.
Diagnostics contain no example values. Inputs are bounded to 20,000 visited
values, depth 12, 1,000 keys or array items and 512 UTF-16 units per string or
key; invalid, cyclic, non-JSON or oversized graphs throw
`invalid or oversized input`. This is static evidence only and does not validate
runtime client behavior or resolve references.
