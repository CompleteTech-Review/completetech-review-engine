# Core CI Turbo cache

The core verification job stores `.turbo/cache` in GitHub Actions. Its key keeps the runner OS and a combined hash of the Node version, lockfile, base TypeScript configuration, and ESLint configuration as a strict boundary. A separate `turbo.json` hash and commit SHA follow that boundary. Restore first prefers the same Turbo configuration, then falls back to an archive with a different Turbo configuration inside the same boundary. The `v2` prefix starts a new cache namespace; the first run after this change is cold.

Turbo still decides whether each task can use an entry based on its own inputs, configuration, dependencies, and declared environment. For example, adding an input to `@ctr/db#test` makes that task miss while an unchanged `@ctr/queue#test` can hit. Global changes may invalidate many or all tasks. API tests explicitly bypass caching so their external diagnostic artifact is recreated. The restore prefix does not change GitHub Actions' branch cache access rules or the workflow's permissions.

The isolated regression in `scripts/turbo-environment.test.mjs` runs both tasks against a warm cache, changes the database task configuration, and checks real execution and cache hits. Run it with `pnpm test:turbo-env` when changing Turbo cache behavior.
