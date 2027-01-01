# ARIA menu button popup fit

`inspectAriaMenuButtonPopupFit` compares caller-normalized base and head snapshots of button controls and their controlled popup targets. A button declares a menu popup when `aria-haspopup` is `true` or `menu`; the target is resolved only within the same document, tree scope, and explicit component scope. A resolved non-menu target is a mismatch. The helper reports it only when the trigger or target location is on a supplied changed line, which supports a popup role change even when the trigger source is unchanged.

Dynamic observations, incomplete scopes, absent targets, unsupported popup tokens, unknown target roles, and multiple candidate targets remain inconclusive. This module does not emit generic ID-reference diagnostics and does not apply combobox popup rules. It performs no DOM execution or source parsing. Findings use the existing ARIA mapping helper and carry `static_tool` tier 0 evidence; no public export is added.
