# Project inventory page value isolation

`readProjectInventory` builds a complete, bounded observation for the offline
additive proposal logic. It performs reads through the supplied source only. It
does not write to a Project or make network calls on its own.

The source may reuse mutable row objects when it returns later pages. The reader
therefore validates and copies each field, option, and view identity as soon as
its page arrives. Field option reads use the captured field ID for every page,
and each response must name that same field. Later changes to source rows cannot
rewrite identities already collected into the inventory.

View `settings` are captured when each page arrives. The reader copies bounded
JSON values using the same depth, node, byte, and string limits as the
preservation verifier. Missing or unsupported values remain unverified. This
keeps later page reuse and later inventory reads from rewriting an earlier view
observation. The additive proposal consumes the successful inventory and
proposes only missing fields, options, and views; options already observed
remain intact and do not become create operations.

Pagination remains bounded by the configured page limit and the 500-node cap.
Repeated or missing cursors, mismatched Project or field bindings, invalid
identities, and oversized inventories fail the read. Cancellation is checked
before and after every source page call. A failed or cancelled read does not
produce a partial inventory for proposal use.

The focused offline verification is:

```bash
pnpm --filter @ctr/planner exec vitest run test/project-page-value-isolation.test.ts test/project-inventory-reader.test.ts --maxWorkers=1
```
