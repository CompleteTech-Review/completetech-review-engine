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

The command prints its loopback URL with an OS-assigned port. It creates a
fresh SQLite file in a temporary directory and removes that directory on
normal shutdown. Each launch starts with an empty database.

- `GET /readyz` checks that SQLite can query the draft table.
- `POST /dev/review-drafts` accepts JSON such as `{"summary":"Synthetic review draft"}`
  and returns a draft with a generated ID and a `Location` header.
- `GET /dev/review-drafts/:id` retrieves that draft.

The tests exercise these endpoints through Fastify injection with temporary
or in-memory SQLite databases and require no listening socket:

```sh
pnpm --filter @ctr/api test test/dev-sqlite.test.ts
```
