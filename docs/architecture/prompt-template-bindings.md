# Prompt template binding comparison

`comparePromptTemplateBindings` compares caller-normalized variable declarations and independently supplied available input names across two revisions. A declaration is identified by its stable template ID and source file and line, then by its variable name. Duplicate declarations and ambiguous or malformed records make the result inconclusive. A variable that changes from optional or absent to required is reported when the new inventory does not provide its name. An old binding that is no longer available for a still-declared variable is reported as `binding-disappeared`.

Each snapshot and each per-template binding inventory must be complete. Dynamic binding inventories, missing inventories and incomplete snapshots return one fixed inconclusive diagnostic; the comparator does not infer inputs from prompt text. Names, identifiers and collection sizes are bounded. Diagnostics contain only template identity, source location and variable names, never prompt bodies or binding values.

All results remain `model_inferred`. This module does not parse or execute templates, invoke a model, establish runtime compatibility, or authenticate that caller supplied inventories correspond to a revision. Integrators must normalize and authorize those inputs independently.
