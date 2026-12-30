# Migration foreign key column pairing

`@ctr/evidence` compares caller-normalized before and after foreign key inventories offline. It identifies a retained constraint by child schema, child table, and constraint name, then compares its complete ordered child and referenced column lists as mappings. A shared reordering of both lists preserves every mapping and produces no finding; a changed mapping reports the actual old and new pairs with the supplied migration source locations.

The comparator is bounded to 10,000 constraints, 64 columns per constraint, and 100 source locations. Inputs with duplicate constraint identities or incomplete inventories are inconclusive. Unequal or empty column lists are invalid because they cannot describe complete pairings. Evidence is capped at `static_tool`.

Referential actions, referenced table changes, and index coverage remain the responsibility of their existing migration checks. This comparison does not parse SQL, establish inventory completeness, or prove runtime database behavior; the caller must supply normalized metadata and trustworthy source locations.
