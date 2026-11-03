---
'@ctr/db': patch
---

Drop tenancy indexes already covered by unique constraints, document the application-owned
`updated_at` policy with the `findings` and ledger-account trigger exceptions, add a
validated `--schema` option that rejects missing schemas instead of falling back to
`public`, make the index drops schema-qualified, and run the production `pnpm db:migrate`
path in CI.
