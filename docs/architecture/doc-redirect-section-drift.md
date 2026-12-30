# Markdown redirect section drift

`compareMarkdownRedirectSectionDrift` compares two caller supplied, normalized snapshots. Each snapshot contains the bounded Markdown route, redirect and link inventory accepted by `resolveMarkdownRedirectChains`, plus trusted section identities keyed by final route and exact renderer anchor. Callers provide explicit before/after link locations (`sourcePath` and line), so input ordering does not define link correspondence.

The helper reuses the resolver's 1,000 item inventory limit, 512 character route/path limit, 2,048 character text limit and 16 redirect hop bound. Only links that resolve successfully on both sides and have nonempty fragments with unique stable identities are compared. A changed identity is reported with both resolved destinations. Missing anchors, incomplete inventories, invalid destinations, cycles, conflicts and other resolver failures are excluded. An identity used by more than one anchor in the same snapshot is ambiguous and excluded.

The comparison cannot establish that supplied link pairs or section identities are true. Callers must derive them from trusted evidence. It does not infer heading identity from slugs, page names or heading text, and it does not report links without fragments or anchors lacking a unique identity. This is deterministic static evidence, not proof of rendered behavior or authorization.
