# Unified v1 figures

**Recreated edition 2 · 24 December 2026**
Part of [Product Spec v1.2](../spec/product-spec-v1.2-reconstructed.md) and [#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236).

Open a figure title for its text description and diagram. The source column links to editable Mermaid. Each export includes the same nodes and edges. The SVG includes an accessible title and description.

| Figure | Subject                                                        | Source            | Exports                       | Basis                                                                                     |
| ------ | -------------------------------------------------------------- | ----------------- | ----------------------------- | ----------------------------------------------------------------------------------------- |
| 00     | [Source register and change control](../spec/figures/00.md)    | [Mermaid](00.mmd) | [SVG](00.svg) · [PNG](00.png) | [Source register](../governance/03-register.md) · E01-F01                                 |
| 05     | [Taxonomy configuration](../spec/figures/05.md)                | [Mermaid](05.mmd) | [SVG](05.svg) · [PNG](05.png) | [Taxonomy](../../planning/taxonomy.md) · E01-F02                                          |
| 08     | [Reconciler event intake](../spec/figures/08.md)               | [Mermaid](08.mmd) | [SVG](08.svg) · [PNG](08.png) | [Manifest](../../planning/manifest.yaml) · E01-F04-T01 to T05                             |
| 09     | [Drift detection and authorized repair](../spec/figures/09.md) | [Mermaid](09.mmd) | [SVG](09.svg) · [PNG](09.png) | [Manifest change control](../governance/manifest-change-control.md) · E01-F04-T06 and T07 |
| 10     | [Project view rollout](../spec/figures/10.md)                  | [Mermaid](10.mmd) | [SVG](10.svg) · [PNG](10.png) | [View registry](../../planning/views.yaml) · E01-F02 and F07                              |
| 11     | [Issue and pull request intake](../spec/figures/11.md)         | [Mermaid](11.mmd) | [SVG](11.svg) · [PNG](11.png) | [Definition of Done](../governance/definition-of-done.md) · E01-F06                       |
| 12     | [Planning readiness](../spec/figures/12.md)                    | [Mermaid](12.mmd) | [SVG](12.svg) · [PNG](12.png) | [Definition of Ready](../governance/definition-of-ready.md) · E01-F03 and F06             |
| 13     | [Acceptance evidence map](../spec/figures/13.md)               | [Mermaid](13.mmd) | [SVG](13.svg) · [PNG](13.png) | [Coverage](../../planning/coverage.md) · Inferred subject                                 |
| 14     | [Taxonomy on the Project board](../spec/figures/14.md)         | [Mermaid](14.mmd) | [SVG](14.svg) · [PNG](14.png) | [Taxonomy](../../planning/taxonomy.md) and [views](../../planning/views.yaml) · E01-F02   |
| 15     | [Stage V2 view groups](../spec/figures/15.md)                  | [Mermaid](15.mmd) | [SVG](15.svg) · [PNG](15.png) | [View registry](../../planning/views.yaml) · E01-F07-T01 to T03                           |
| 16     | [Manifest version and traceability](../spec/figures/16.md)     | [Mermaid](16.mmd) | [SVG](16.svg) · [PNG](16.png) | [Manifest change control](../governance/manifest-change-control.md) · E01-F03             |

The [manifest](../../planning/manifest.yaml) traces several tasks to multiple figures. Figures 05, 10 and 14 cover configuration, rollout and ongoing board use. Figures 08 and 09 distinguish event intake from repair. The subject of Figure 13 is inferred from the coverage matrix and acceptance process. The source does not identify the original Figure 13.

## Check the figure files

Run the local regression test after changing a figure, its description or this index:

```sh
python3 -m unittest -v scripts/tests/test_spec_figures.py
```

It checks the numbered specification descriptions, editable Mermaid, SVG and PNG links, accessible text and PNG headers without rendering the diagrams.

## Regenerate the exports

Edit the numbered `.mmd` files and keep each `accTitle` and `accDescr` in sync with its text description. The shared [theme](theme.json) disables HTML labels and uses deterministic identifiers. For this edition the renderer used Mermaid CLI 12.2.0, Chromium 158, DejaVu Sans and librsvg 2.63.4. Provide `mmdc` and `rsvg-convert` on the local PATH. Set `PUPPETEER_EXECUTABLE_PATH` when using an existing Chromium installation.

```sh
bash docs/figures/render.sh
git diff --stat -- docs/figures
```

The script renders the SVG, preserves spaces between text spans and exports a PNG at twice the SVG resolution. Compare the diagrams at normal reading size. Check labels, edge directions, decisions and accessible descriptions. Font or renderer differences can affect layout. Submit the source, both exports and any affected text together under [specification change control](../spec/product-spec-v1.2-reconstructed.md#versioning-and-change-control).

## Change history

On 24 December 2026 the second edition added editable Mermaid, reproducible SVG and PNG exports and source traces for all eleven figures. The [first reconstruction](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1406) provided explanatory sketches on 14 December 2026. The old sketches remain at their original URLs for historical references.
