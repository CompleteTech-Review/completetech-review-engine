# dbt source column rebinding comparison

`compareDbtSourceColumnRebinding` compares complete caller-supplied base and head inventories. Source records carry a logical source ID, a caller-resolved relation identity, and logical columns with physical column identities and classification IDs. Explicit resolved column edges connect source columns through model columns. A finding requires the logical source and column to remain, the relation identity and classification to remain stable, and the physical column identity to change.

Findings identify the logical source reference, classification, retained consumer, and a deterministic shortest column path. Traversal is cycle-safe and bounded by the inventory edge limit. Diagnostics describe incomplete inventories, unresolved bindings, unavailable classification metadata, and unresolved source lineage. Output contains no relation identities or physical column names.

This is model-inferred comparison evidence from caller-provided metadata. It does not execute dbt, read warehouse data, infer exposure from values, or report physical relation retargeting. A relation change is handled by the separate source relation drift comparison.
