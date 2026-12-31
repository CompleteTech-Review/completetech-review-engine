# Static dialog accessible name source evidence

`inspectAriaDialogNameSource` compares caller-normalized snapshots and considers only nodes explicitly identified as `dialog` or `alertdialog`. It reuses the bounded ARIA relationship inspection contract for IDs and `aria-labelledby`/`aria-describedby` input validation. References resolve only inside the same document and tree scope; duplicate IDs are ambiguous. A missing title is conclusive only for a complete, non-dynamic inventory.

A finding is emitted when a previously named dialog now has a missing or ambiguous `aria-labelledby` target, or when a caller-supplied computed-name observation is definitively `empty`. A supplied `resolved` name and a nonempty explicit `aria-label` preserve valid alternative naming. Ordered IDREF tokens are retained by the input and checked individually. `aria-describedby` never supplies a name by itself. Incomplete and dynamic evidence remains inconclusive.

The helper maps its `dialog-name` observation using the caller's versioned ARIA rule mapping, preserving its WCAG criteria and `static_tool` evidence level. It consumes synthetic normalized evidence only: it does not parse source, execute a checker, simulate focus, or claim browser or assistive technology behavior. The caller must authenticate and bind snapshots, computed-name observations, provenance, and mapping to the reviewed revision.
