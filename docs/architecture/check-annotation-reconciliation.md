# Check-run annotation reconciliation

The GitHub client can read a completed check run on an admitted head SHA. It requests only `checks: read` for the authorized repository. It checks the app, run, head, status and annotation count before and after reading bounded pages. Replacing annotations without changing their count during pagination can escape this check.

## Reading known runs

A trusted operator supplies the authorized installation, repository, head and run IDs. The operator also supplies a consistent snapshot of normalized SARIF uploads for the same scope. Tool name, version and tier come from a trusted registry. The operator must establish snapshot completeness before asserting `complete: true`.

```ts
const reader = createCheckRunClient(binding);
try {
  const results = await ingestCheckAnnotations({
    scope: { installationId, repositoryId, headSha },
    reader,
    checkRunIds,
    uploads,
    complete: true,
    toolProvenance: (appId, checkRunId) => trustedToolRegistry.lookup(appId, checkRunId),
  });
  // Only the indexes in each result's countable array qualify for this snapshot.
} finally {
  reader.close();
}
```

## Counting evidence

Each result preserves its app and check-run identity. A result stays unresolved if any upload could overlap that run. An upload source can establish that a specific run is unrelated through verified provenance. Different text alone cannot establish independence. Identical diagnostics in eligible annotations also stay unresolved because they could represent separate rules. The eligibility of a result is independent of run order. An annotation can contribute at most static-tool evidence.

Rebuild the snapshot whenever either source changes. Differently worded annotations can still refer to one finding across runs. The library does not discover runs, assemble an authoritative snapshot, persist counts or feed the review decision. If other upload formats are present, do not assert completeness until they are covered by the reconciliation contract.
