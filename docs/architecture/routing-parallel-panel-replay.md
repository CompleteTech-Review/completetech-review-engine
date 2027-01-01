# Parallel panel routing replay

`apps/web/test/routing-parallel-panel-replay.test.tsx` extends tenant dashboard
routing coverage in jsdom with controlled session responses and fake polling
timers. Production routing decisions, authorization checks, and display design
are unchanged.

## Passive observations covered

1. **Shared head SHA across expanded repositories:** Both `org/alpha` and
   `org/beta` are expanded at the same time and return reviews with the same
   40-character `headSha`, while keeping distinct review IDs, routing table
   versions, policies, tier assignments, fusion groups, and justifications. Each
   record stays scoped to its own repository panel.
2. **Collapse, reopen, and late stale resolution:** The initial request for
   `org/alpha` is held pending while `org/beta` is expanded. Collapsing
   `org/alpha` aborts that request so `org/beta` completes on the next polling
   interval and renders its own routing record. Reopening `org/alpha` on the
   following polling interval renders the newer `org/alpha` response while
   `org/beta` remains populated. Resolving the old delayed `org/alpha` request
   last does not attach stale routing fields to either the reopened `org/alpha`
   panel or its neighbor.
3. **Omitted routing projection:** A later refresh omits `routing` on the
   `org/alpha` review while `org/beta` remains populated. The `org/alpha` panel
   clears its previous routing details without rendering the missing-record
   message (`No routing details recorded.`), while `org/beta` keeps its full
   routing details.
4. **Omitted optional routing metadata:** A final refresh returns a passive
   `org/alpha` routing object without `policy`, `tiers`, `risk`, `fusionGroups`,
   or `justification` (`null`). Those optional labels disappear from `org/alpha`
   while `org/beta` retains its populated record.

## Out of scope

This test is strictly offline and uses synthetic responses in jsdom. It does not
exercise live backend authorization, database column grants, or production
routing execution.
