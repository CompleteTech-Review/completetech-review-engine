# API webhook secret file references

The ordinary API startup can opt into mounted files for the Review and Planner GitHub
webhook secrets. Set `CTR_WEBHOOK_SECRET_MODE=files` and supply any of these path
variables to files readable by the API process:

| File reference                                | Purpose          |
| --------------------------------------------- | ---------------- |
| `GITHUB_WEBHOOK_SECRET_FILE`                  | Review current   |
| `GITHUB_WEBHOOK_SECRET_PREVIOUS_FILE`         | Review previous  |
| `GITHUB_PLANNER_WEBHOOK_SECRET_FILE`          | Planner current  |
| `GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS_FILE` | Planner previous |

A previous value requires its own app's current value. Each file must be a regular
file containing valid UTF-8, at least 16 characters and no more than 4096 bytes.
Bytes are used as written, including newlines; do not add one unless it is part of the
secret. Empty references, unreadable files, invalid pairs and any inline Review or
Planner webhook secret (even an empty one) stop startup. Errors do not include file
paths or values. The resolved values are passed directly to configuration validation,
not written to the process environment. Restrict mount access to the API identity.

Without the mode variable the existing inline and local development configuration
continues to work; file references are ignored. The isolated SQLite development mode
ignores these settings. This path does not change Stripe secrets, private keys or
other services. See [webhook signatures](webhook-signatures.md) for route behavior.

The files are read once before the API listens. To rotate an app, mount the new current
value and the retiring value as previous, then restart every API instance. After the
sender has switched and the overlap is no longer needed, remove the previous reference
and restart again. Updating a mount alone does not refresh a running process. Coordinate
mount delivery, rollout and rollback with the environment owner; this code does not
provision a vault or prove delivery in any environment.
