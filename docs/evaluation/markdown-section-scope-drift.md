# Markdown section scope drift evaluation

`compareMarkdownSectionScopeDrift` compares retained internal fragment links against caller supplied heading inventories. It recovers heading ancestry from ordered levels, then compares the nearest ancestor carrying a stable `sectionId`. A finding includes the referring link location, target path and fragment, old and current target lines, and both section identities. Repeated target anchors and incomplete inventories remain unknown. Link parsing follows `validateInternalDocLinks`; external destinations are excluded and no Markdown renderer is run.

Replay the independent clean and defect labels, scoring exact diagnostic witnesses, with unknowns counted separately:

```sh
pnpm --filter @ctr/evidence exec vitest run test/markdown-section-scope-drift.test.ts
```

The fixture covers heading insertion with unchanged ancestry, a moved subsection, repeated heading anchors, a relative link across documents, and an incomplete heading inventory. The fixture replay expects exact determinate witnesses and exact unknown labels.

## Limits

The caller supplies normalized inventories, stable identities, line numbers, and completeness flags. This helper does not extract Markdown headings, establish identity continuity, execute a renderer, or fetch external URLs. Results are static tool evidence and do not prove that a rendered site uses the supplied anchors. External evaluation, release floors, and runtime exports are outside this change.
