# Locale hardcoded label regression evidence

`detectHardcodedLabelRegressions` is a package-private, offline evidence helper. The
caller supplies a complete prior set of stable element and attribute matches to
confirmed translation IDs, plus current literal observations and changed lines. A
finding requires both extraction sets to be complete, a prior translation reference,
the same stable element ID and attribute in the current extraction, a nonempty literal,
and overlap with a changed line. This proves a localized label was replaced at the
matched control; it does not infer a translation or interpret JSX.

The stable element ID lets an element move without losing its prior match. Attribute
identity keeps neighboring controls separate. A current missing label, dynamic
expression, identifier, empty literal, or localized value cannot establish a
replacement. Unchanged literals and unmatched controls are also omitted. `text`
attributes have `visible_text` context; accessible name and description attributes
have `accessible_label` context.

Diagnostics contain the stable element ID, translation ID, attribute context, source
location, changed-line overlap, and a fixed code. Literal content is used only to
exclude empty strings and is never returned or included in errors. Input order does
not affect diagnostic order. The helper uses the shared changed-line index and does
not parse JSX, execute code, call translation services, or detect languages.

The labeled v1 fixture covers a confirmed replacement and a still-localized clean
control. Its score is asserted by the targeted test. It is local evidence only and
does not claim that a repository scanner or live review ran.
