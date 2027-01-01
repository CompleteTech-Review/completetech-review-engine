# Velero restore namespace capacity

`reviewVeleroRestoreNamespaceCapacity` aggregates caller-supplied claim size requirements after explicit source namespace remapping, then compares the total with remaining quota for the restore namespace and storage class. Claim identity includes both source namespace and claim name, so a shared reference is counted once while same-named claims from different backed-up namespaces remain distinct. Independent destination and storage-class groups are evaluated separately.

## Evidence and uncertainty

The helper accepts bounded normalized records, preserves file and line attribution, sorts results deterministically, and labels results `model_inferred`. Missing claim sizes or quota, conflicting records, unsafe totals, and a source namespace mapped to multiple destinations produce an unknown check. Equal requested and remaining bytes fit. The check describes declared requirements only; it does not inspect live Kubernetes quota, account for other consumers, verify storage provisioning behavior, or simulate a restore.

## Rollback and integration

Rollback consists of removing this standalone helper, its focused test, this note, and its changeset. It is not wired to package exports or a restore workflow. Connecting authenticated inventory and quota normalization, resolving destination mapping ambiguity, and validating findings in a cluster remain future integration work.
