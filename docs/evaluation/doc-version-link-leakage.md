# Versioned documentation link leakage replay

`fixtures/evaluation/doc-version-link-leakage-v1/corpus.json` is a local,
synthetic replay for `detectDocVersionLinkLeakage`. The caller supplies release
roots, shared roots, permitted cross-release pairs, file inventories and
extracted links. The check resolves relative links to repository-relative paths,
uses path segment boundaries, and selects the most specific unambiguous release
root. It reports retained links by caller identity with source line and source
and destination release IDs. Missing destinations do not produce leakage
findings. Incomplete inventories label any findings inconclusive.

The corpus covers the `v1`/`v10` boundary, nested release roots, shared glossary,
approved migration links, same-release copied guide, missing destination and a
partial inventory. The Vitest replay compares whole witnesses, including line,
resolved destination and both release IDs. Its one scorable witness gives 1 true
positive, 0 false positives and 0 misses (precision 1.00, recall 1.00). Clean and
incomplete cases yield no scorable witness. Run it with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/doc-version-link-leakage.test.ts --maxWorkers=1
```

This replay checks only these supplied static inventories. It does not extract
Markdown links, establish inventory provenance or completeness, consult hosted
documentation, or establish production quality. It sets no release floor. Any
external evaluation and release policy remain open to their owners.
