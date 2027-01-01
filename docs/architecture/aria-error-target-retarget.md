# Static ARIA error target retarget evidence

`inspectAriaErrorTargetRetargets` is a bounded internal helper in `@ctr/evidence`
that extends `inspectAriaErrorMessageLinks` to detect changes where an invalid
control still resolves a unique `aria-errormessage` ID, but the resolved element
is now declared to belong to a different field.

## Inputs and identity contract

The caller supplies `before` and `after` snapshots containing normalized
documents. Each snapshot is validated through `inspectAriaErrorMessageLinks` so
document and tree-scope resolution follows the existing exact, case-sensitive ID
rules.

In both snapshots:

- Every node with `ariaErrormessage` must provide an explicit, unique
  `controlId`.
- Every node with an `id` must provide an explicit, unique `targetId` and a
  nonempty `ownerControlIds` list of unique declared owning control IDs.
- Shared messages are represented by listing every declared owning control ID in
  `ownerControlIds`.
- Identity strings must be nonempty, at most 512 characters, and contain no
  ASCII control characters.

The helper never infers ownership from message text, proximity, or DOM order. It
does not parse source, run a browser, or inspect a live page.

## Comparison rules

Controls are matched across `before` and `after` by stable `controlId`. For each
referencing control in `after`:

- Controls with `aria-invalid="false"` (`not-invalid`) are ignored.
- Controls in dynamic (`dynamicContent: true`) or incomplete (`complete: false`)
  documents are recorded as uncertainties (`dynamic_content`,
  `incomplete_document`) rather than findings.
- Duplicate targets (`duplicate_target`), missing targets (`missing_target`),
  and unrecognized or missing validity (`unknown_validity`) are recorded as
  uncertainties rather than owner-retarget findings.
- When the control resolves a unique target in a complete, non-dynamic document
  and `ownerControlIds` includes `controlId`, the link matches (including after
  consistent ID renames or when using a shared message).
- When `ownerControlIds` does not include `controlId`, the helper checks the
  control in `before`. If the baseline control is missing or unresolved, or came
  from a dynamic or incomplete document, it records an uncertainty instead of a
  finding. If the baseline control was already mismatched, it is omitted. Only a
  newly mismatched owner produces a `newly_mismatched_owner` finding
  (`aria/errormessage-owner-retarget`) with both control and target source
  locations and baseline context.

Returned location objects and owner lists are cloned so caller mutations cannot
affect results.

## Input bounds

Per snapshot:

- 200 documents, 20,000 nodes, and 20,000 references (from
  `inspectAriaErrorMessageLinks`).
- 20,000 total owner declarations and 256 declared owners per target.
- 1,000,000 aggregate characters across the base link fields plus an additional
  1,000,000 aggregate characters across `controlId`, `targetId`, and
  `ownerControlIds`.

## Evidence limitations

Findings are `static_tool` tier 0 evidence at most. They establish only what the
caller-provided snapshots declare about explicit ID references and stable
identities. They do not establish rendered visibility, live DOM behavior, WCAG
conformance, or that a screen reader announces the intended message.

The caller is responsible for authenticating snapshots, supplying accurate
stable identities and ownership declarations, setting completeness and
dynamic-content flags honestly, and binding snapshots to the reviewed commits.
Uncertainties are not findings and do not imply that ownership matches.
