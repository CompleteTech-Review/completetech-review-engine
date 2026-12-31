# Journey form value retention comparison

`compareJourneyFormValueRetention` compares caller-normalized field metadata and reset behavior across previous and head inventories. Fields join by exact flow, step, action, and stable field identifiers, so presentation labels can change without breaking identity. Error exit identifiers keep retry paths distinct; success transitions are separate from error retry paths.

A diagnostic requires complete inventories, a matching error transition in both revisions, a field explicitly expected to be retained in both, and known behavior changing from retained to reset. Unknown behavior, missing transitions, and fields marked for intentional clearing produce no loss claim. Incomplete inventories return `inconclusive` without partial findings. Counts and identifiers are bounded, and output is sorted deterministically.

Inputs contain metadata and categorical reset behavior only; actual form values are neither accepted nor emitted. Findings are capped at `model_inferred`: this offline comparison does not execute forms, establish that inventories are exhaustive beyond their completeness declarations, or verify user-visible runtime behavior. It does not alter recovery-path analysis, tool execution, package exports, or runtime wiring.
