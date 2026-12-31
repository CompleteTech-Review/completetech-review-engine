# Static expanded disclosure visibility evidence

`inspectAriaExpandedVisibility` consumes caller-normalized document snapshots. A
finding requires a complete, non-dynamic document; a trigger with an explicit
boolean `aria-expanded="true"`; one `aria-controls` ID reference; and exactly
one matching ID in the same tree scope whose extracted HTML hidden state is
explicitly `hidden`. Locations for both the trigger and region are retained.
Collapsed triggers, unknown hidden state, duplicate or unresolved IDs, IDs in
other tree scopes, and controls naming multiple regions produce no finding.
The HTML `hidden="until-found"` state is excluded.

Findings are sorted by trigger and region location. WCAG references are copied
only from the supplied mapping for `aria/expanded-hidden-region`; without that
mapping, findings carry an empty reference list. The evidence ceiling is
`static_tool` (Tier 0). Input is bounded to 200 documents, 20,000 nodes,
20,000 control references and 1,000,000 aggregate characters.

The helper trusts caller-supplied extraction, locations, tree scopes, stability
and completeness. It does not infer CSS visibility, parse source, run a browser,
or simulate interactions. An explicit HTML hidden state does not establish what
CSS or runtime behavior ultimately renders.
