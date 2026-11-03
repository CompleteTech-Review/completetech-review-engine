---
'@ctr/db': patch
---

Drop tenancy indexes already covered by unique constraints, document the application-owned
`updated_at` policy and the `findings` trigger exception, add a validated `--schema` option
to the migration CLI, and run the production `pnpm db:migrate` path in CI.
