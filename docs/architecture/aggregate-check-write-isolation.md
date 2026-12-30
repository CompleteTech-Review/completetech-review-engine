# Aggregate check append write isolation

The aggregate completion lifecycle validates the composed check and bounds its output
before beginning asynchronous writes. Annotation delivery passes a shallow snapshot of
that output to `appendAnnotations`; the completed update retains the validated output
object, conclusion and lifecycle dashboard URL. This prevents a writer that mutates its
input during annotation delivery from changing the eventual check completion.

The existing lifecycle already snapshots annotation entries before asynchronous work,
preflights the check identity, bounds summary and text, and sends the terminal update
only after the append resolves. Tests for this change use a recording writer that
replaces append output fields, including an over-limit summary, and verify the final
update still carries the validated title, bounded summary, text, conclusion and URL.

An append rejection or cancellation after an acknowledged append leaves the lifecycle
in `update_uncertain`. It sends no terminal update and refuses retry in that lifecycle;
external reconciliation is required. These tests are offline and do not prove live
GitHub acceptance or recovery behavior.
