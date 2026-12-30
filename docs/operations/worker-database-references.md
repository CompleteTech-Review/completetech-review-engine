# Worker database file references

Worker processes can read database URLs from task-mounted files by setting
`CTR_WORKER_DATABASE_REFERENCE_MODE=files`. The startup path selects only the
references it needs:

| File variable                           | Setting                            | Used by                                                                    |
| --------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| `CTR_MOCK_TENANT_DATABASE_URL_FILE`     | `CTR_MOCK_TENANT_DATABASE_URL`     | ordinary worker mock execution, reference worker, persisted mock execution |
| `CTR_SNAPSHOT_TENANT_DATABASE_URL_FILE` | `CTR_SNAPSHOT_TENANT_DATABASE_URL` | snapshot admission and queue reference consumer                            |
| `CTR_QUEUE_METADATA_DATABASE_URL_FILE`  | `CTR_QUEUE_METADATA_DATABASE_URL`  | queue reference consumer                                                   |

In file mode, each required role must have its file variable and must not also
have its inline URL variable. A process may not supply references for roles its
entrypoint does not use. Files must be regular files containing valid UTF-8 and
at most 4096 bytes. Errors use a fixed message and do not disclose paths or
values. The resolved values remain in a private startup snapshot; the process
environment is not modified. Existing URL validation and local database checks
still apply after resolution.

Without the mode variable, existing inline configuration and local development
behavior continue unchanged; file variables are ignored. Help commands return
before reference loading or connection setup. Restrict each mount to the worker
identity that needs that role.

References are read once at startup. To rotate a database credential, update
the mounted file and restart the relevant worker processes. Updating the mount
does not refresh a running process. Coordinate restart and rollback with the
environment owner. This change does not provision infrastructure, vault entries,
or task mounts, and it does not establish live delivery or rotation evidence.
