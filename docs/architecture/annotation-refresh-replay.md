# Check annotation refresh replay

`ingestCheckAnnotations` evaluates a caller-supplied complete inventory of check runs and normalized uploads for one installation, repository and head. A complete refresh is a new evaluation: it reads each listed run again and reconciles those results against the upload list supplied for that call. The function does not keep state between calls or update results returned by an earlier call.

The replay test starts with a countable annotation and no uploads, then adds an overlapping normalized SARIF upload. The refreshed result moves the annotation to `unresolved`, while the earlier result remains countable. A later refresh also includes a distinct run and an upload-source attestation that identifies that run as unrelated; its annotation remains countable while the potentially overlapping run stays unresolved. The test uses a fake reader and normalized SARIF bytes, so it covers the reconciliation contract offline without exercising GitHub access.

Run identity includes both app ID and check-run ID. An unrelated-run attestation for app 3, run 4 does not establish non-overlap for app 7, run 4. An incomplete refresh is rejected before reading. If any read in an otherwise complete refresh fails, the promise rejects and no partial result is returned.

The caller still owns authorization, inventory completeness, snapshot consistency and refresh timing. This library does not discover runs, persist counts or make live requests. See [check-run annotation reconciliation](check-annotation-reconciliation.md) for the base reconciliation contract.
