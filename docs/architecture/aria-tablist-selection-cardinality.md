# Static ARIA tablist selection cardinality

`inspectAriaTablistSelectionCardinality` evaluates caller-normalized snapshots of
tablist groups and tabs. It uses the supplied resolved owner ID and tree scope
for each tab; IDs may repeat in different scopes. Only tabs directly owned by a
group count toward that group's cardinality, so nested tablists are evaluated
independently. Child order does not affect results.

For a stable, complete, single-select tablist with complete membership and known
tab roles and `aria-selected` states, the helper reports an explicit
contradiction when multiple tabs are selected or when every tab is explicitly
unselected. A tablist with no observed tabs, an incomplete document or
membership, a changing state, unknown selection state, or unresolved tab role
is inconclusive. Explicit multiselect groups are skipped. The helper does not
infer ownership, roles, state or completeness from source or a live DOM.

The caller supplies a mapping version and separate WCAG references for multiple
selection and no selection. Results and observations carry that version;
observations include source locations and Tier 0 `static_tool` evidence. The
helper does not validate the caller's WCAG mapping or authenticate the snapshot,
ownership, state, completeness, locations or commit. It cannot establish
keyboard behavior, rendered state, assistive technology behavior or WCAG
conformance.

Inputs are bounded to 200 documents, 2,000 groups, 20,000 tabs and 1,000,000
aggregate string characters. Mapping lists are limited to 20 unique WCAG
references each, with each reference at most 128 characters. The helper is
internal to the evidence package and does not inspect a browser.
