# SQLite development API

This single-user API mode is unsupported for production. Use it for synthetic
review drafts on your own machine. It has no authentication and listens only
on IPv4 loopback. Webhooks, identity, billing, workers, and the standard
PostgreSQL-backed workflows are outside this mode.

With the repository dependencies installed and Node.js 24 active, run from
the repository root:

```sh
NODE_ENV=development pnpm --filter @ctr/api dev:sqlite
```

The command selects the standard API entry point and application builder
with an isolated SQLite configuration. The same mode is available directly
from the built API with `CTR_API_SQLITE_DEVELOPMENT=1 NODE_ENV=development`
in the process environment. Leave the selector unset for ordinary API startup.
Other values fail startup. SQLite mode ignores the repository environment
file, host and port overrides, external service configuration, billing,
authorization stores and telemetry. The server has no authentication.
Use synthetic data only, even on a shared machine.

Use the printed `http://127.0.0.1` URL with its OS-assigned port. The server
rejects other hosts and any supplied browser origin that differs from that
URL. These checks cannot prevent another local process from accessing the API.
Each launch creates an empty SQLite file in a temporary directory and
removes that directory on normal shutdown.

- `GET /healthz` returns the standard API service health.
- `GET /readyz` checks that SQLite can query the draft table.
- `POST /dev/review-drafts` accepts JSON such as `{"summary":"Synthetic review draft"}`
  and returns a draft with a generated ID and a `Location` header.
- `GET /dev/review-drafts/:id` retrieves that draft.

The tests exercise these endpoints through Fastify injection and an ephemeral
loopback listener. They check isolation from normal API routes, disk-backed
reads after reopening, shutdown cleanup and rejection of production startup.

```sh
pnpm --filter @ctr/api^... -r build
pnpm --filter @ctr/api test test/dev-sqlite.test.ts test/sqlite-startup.test.ts
```
