# Check-annotation ingestion snapshot ownership

`ingestCheckAnnotations` evaluates one caller-supplied check-run and upload snapshot across sequential asynchronous `readAnnotations` calls. Because callers can mutate input objects or returned arrays while a read is pending, the function captures and freezes its own copy of the snapshot before dispatching requests and detaches each reader result before requesting the next run.

## Ownership boundaries

- **Caller responsibilities** (unchanged): authorize installation, repository, head SHA, and check-run IDs; ensure the upload list is complete for that scope; establish verified `unrelatedCheckRuns` attestations from trusted upload sources; and resolve trusted tool provenance (`toolName`, `toolVersion`, `tier`).
- **`ingestCheckAnnotations` responsibilities**: preserve the exact snapshot received at call time throughout the asynchronous read loop and pass only the captured snapshot into `reconcileCheckAnnotations`.
- **Out of scope**: check-run discovery, network calls, consumer selection, authoritative snapshot assembly, and storage persistence.

## Snapshot lifecycle

1. **Before dispatching any reader call**
   - Validate and freeze `scope` (`installationId`, `repositoryId`, `headSha`).
   - Validate `complete === true`, `checkRunIds` length (`<= 100`), uniqueness, and positive safe-integer values on a copied, frozen `checkRunIds` array.
   - Capture `reader`, its `readAnnotations` method reference, and the `toolProvenance` callback reference.
   - Validate and snapshot `uploads` (`<= 100` uploads, `<= 2000` total upload results, matching scope, valid SARIF result fields, and valid `unrelatedCheckRuns` entries `<= 100` per upload). Each upload, its `evidence`, `tool`, `results`, and `unrelatedCheckRuns` array/entries are copied and frozen.
   - Invalid or oversized inputs fail before any run is read.
2. **After each `readAnnotations` resolution (before dispatching the next run)**
   - Capture and validate the returned scope, `appId`, and `checkRunId` against the captured `scope` and requested ID.
   - Enforce cumulative annotation count (`<= 2000`) and serialized JSON byte budget (`<= 2 MiB`).
   - Detach `annotations` by serializing once (reusing the string for the byte check) and parsing into a fresh frozen array so later mutations to the reader's returned array or objects cannot alter earlier runs.
   - Copy and freeze the trusted provenance fields (`toolName`, `toolVersion`, `tier`) alongside the verified `appId` and `checkRunId`.
3. **Reconciliation**
   - Pass only the captured `scope`, `runs`, and `uploads` to `reconcileCheckAnnotations`.
   - Overlap handling stays conservative: runs remain unresolved unless every captured upload attests the exact `(appId, checkRunId)` pair as unrelated, and indistinguishable eligible diagnostics stay unresolved.
   - The total `upload.results + run.annotations` result limit (`<= 2000`) remains enforced.

## Limits still open

Discovery of check runs, assembly of an authoritative complete snapshot, persistence, consumer selection, and live GitHub testing remain outside `@ctr/evidence` and require maintainer decisions in the owning callers (see `docs/architecture/check-annotation-reconciliation.md`).
