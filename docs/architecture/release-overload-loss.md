# Offline release overload loss

`compareReleaseOverloadLoss` compares bounded caller-resolved inventories for a
base and head snapshot of one package. Each declaration group is identified by
package, export subpath, exported name, and callable kind (`function` or
`constructor`). Its `signatures` contain opaque identities and explicit roles;
only `overload` identities participate, so implementation signatures are excluded.

A diagnostic is emitted for each public signature identity present in a complete,
resolved base group and absent from the corresponding complete, resolved head
group. The result includes the group coordinates, the lost opaque identity, and
whether any public alternatives remain. Reordering and additions do not count as
loss. A removed export group is omitted because no same group remains in head.

Inputs are capped at 1,000 groups and 10,000 signatures per inventory. Package,
subpath, exported-name, callable-kind, identity, uniqueness, and completeness
fields are validated. An incomplete inventory makes the comparison inconclusive
and suppresses loss comparison. An ambiguous extraction or incomplete declaration
makes its group inconclusive and suppresses that group's comparison. Diagnostics
contain no source text or source locations.

The evidence level is `static_tool`: the module trusts the caller's extraction,
identity stability, package binding, and completeness claims. It does not parse
TypeScript, invoke a compiler, infer overload resolution, check assignability,
select release versions, or prove runtime behavior. It remains internal to
`@ctr/evidence` and is not wired into shared exports, tool execution, CI ingestion,
or release policy.
