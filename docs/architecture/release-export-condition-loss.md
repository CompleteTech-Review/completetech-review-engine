# Offline release export condition loss

`compareReleaseExportConditionLoss` accepts the bounded base and head package
entrypoint inventories defined by `checkReleaseEntryPointTargets`. Each inventory
must name the same package and represent a complete, resolved observation of its
published entrypoints. A condition identity is the exact package, subpath and
condition tuple; target paths are not part of that identity. Moving a target under
the same condition is therefore retained. When a base condition disappears from a
subpath that remains in head, the result reports `missing-condition`. A subpath
removed entirely does not produce that diagnostic.

Packed artifact omissions remain separate `missing-target` diagnostics from the
release entrypoint helper. This comparison does not resolve modules, evaluate
condition ordering, infer fallback behavior, or select a semantic version. If
either inventory is incomplete or contains unresolved patterns, condition-loss
comparison is suppressed and the helper's fixed unresolved or incomplete
diagnostics leave the result inconclusive. Duplicate condition identities,
malformed bounded inputs and changed package identities are rejected.

Diagnostics have deterministic ordering and carry an evidence ceiling of
`static_tool`. The caller must authenticate the inventories and bind them to the
intended package revisions; this offline module does not establish that extraction
occurred or that the inventories are complete. It is internal to `@ctr/evidence`
and is not added to shared exports, tool execution, CI ingestion or release policy.
