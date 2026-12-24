# Ingest a workflow artifact

Use `ingest-workflow` to normalize one extracted report and store it as encrypted review evidence. Before running the command, authorize the repository and workflow run for the tenant and review. Verify the run's head commit and the artifact's membership in that run. Download the artifact, enforce archive size limits and safely extract the selected member into a trusted directory.

Create the manifest yourself from the verified member. Never take it from the archive. This example uses placeholder values. Set `report.size` to the member's exact byte length and `report.sha256` to its SHA-256 digest in lowercase hexadecimal.

```json
{
  "version": 1,
  "binding": {
    "tenantId": "11111111-1111-4111-8111-111111111111",
    "reviewRunId": "22222222-2222-4222-8222-222222222222",
    "artifactId": "33333333-3333-4333-8333-333333333333",
    "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "source": {
    "repository": "owner/repo",
    "runId": "123",
    "artifactId": "456",
    "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "member": "reports/results.xml"
  },
  "report": {
    "format": "junit",
    "size": 1234,
    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }
}
```

Run this command in `packages/evidence` with the existing evidence operator configuration and the configured database and AWS services.

```sh
pnpm evidence ingest-workflow CONFIG MANIFEST REPORT [CHANGES]
```

`REPORT` is the path to the extracted member. The command checks it against the manifest and verifies the internal binding and source head against `CONFIG`. It never opens the archive or uses `source.member` as a local path. The manifest limit is 16 KiB. Each input must be a nonempty regular file in a trusted, stable directory. The reader refuses final symlinks and limits reads even if a file grows.

| Manifest format              | Report limit | Additional input                  |
| ---------------------------- | ------------ | --------------------------------- |
| `sarif`                      | 4 MiB        | None                              |
| `junit`                      | 8 MiB        | Changed lines                     |
| `lcov`, `cobertura-xml`      | 16 MiB       | Changed lines                     |
| `eslint-json`, `vitest-json` | 4 MiB        | Changed lines and `report.origin` |

Supply the changed-lines JSON as `CHANGES` where required. Its limit is 1 MiB. For tool JSON, use the authorized origin `caller_claimed`, `model_inferred` or `executed`. A workflow artifact alone cannot establish execution or a trust tier. The normalizers and storage runtime apply their own output limits.

After storage succeeds, retain the JSON receipt in an authorized audit system. It contains the status, internal binding, external source identity, format, size, digest and optional origin. Stored evidence includes the source digest. Only the receipt links it to the external workflow identifiers. Use a distinct evidence binding for each report.
