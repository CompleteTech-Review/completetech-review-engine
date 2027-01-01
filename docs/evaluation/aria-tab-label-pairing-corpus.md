# AccessFirst ARIA tab label pairing corpus v1

The [six synthetic snapshots](../../fixtures/evaluation/aria-tab-label-pairing-corpus-v1/corpus.json)
replay [`inspectAriaTabPanelPairing`](../architecture/aria-tab-panel-pairing.md)
version 1.0.0. The inspector already checked explicit relationships within a tree
scope. This replay adds independent labels and measures where it attributes each
inconsistent pairing.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-tab-label-pairing-corpus.test.ts test/aria-tab-panel-pairing.test.ts --maxWorkers=1 --reporter=verbose
```

## Local results

The two sibling scopes reuse the same tab and panel IDs, file and line numbers.
In the left scope, each panel names the other tab. In the right scope, each panel
names its controller and a heading. The inspector reported both swaps and left
both consistent pairs clean (2/2). A duplicate panel ID, a dynamic document and
an incomplete inventory each yielded `unknown`. Two further snapshots omitted
`aria-controls` or `aria-labelledby` and yielded no result. These three unknowns
and two omissions contribute neither clean pairs nor labelled defects.

The inspector reports the tab location. The replay uses that location and tab ID
to find the scope, then looks up the unique panel there. It matches each prediction
to at most one unused label by document, scope, both IDs, both paths, lines and
columns, rule code, mapping version, ordered WCAG criteria and Tier 0
`static_tool` evidence. The fixture supplies `wcag-2026.1` and `1.3.1`.

| Replay                                  | Exact matches | Extras | Misses | Precision (matches / predictions) | Recall (matches / labelled defects) |
| --------------------------------------- | ------------: | -----: | -----: | --------------------------------: | ----------------------------------: |
| Original                                |             2 |      0 |      0 |                        2/2 = 1.00 |                          2/2 = 1.00 |
| One prediction moved to the right scope |             1 |      1 |      1 |                        1/2 = 0.50 |                          1/2 = 0.50 |

Moving the tab to its sibling's column also moves the panel lookup. The number
of predictions stays at two while the original pair loses its match.

This local static replay makes no claim about keyboard behavior, browser
behavior, accessibility or WCAG conformance. It does not validate the mapping
or source extraction, update the external evaluation repository, set an
AccessFirst quality floor or change a release gate.
