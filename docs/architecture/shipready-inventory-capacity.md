# ShipReady required-check inventory capacity

The required-check assessor accepts at most 1,000 runs in one complete local
inventory. This is an input validation bound: an inventory with 1,001 rows is
unknown, because it cannot establish that a matching required check is absent.
The bound does not change how the GitHub reader paginates or collect its pages.
The reader must still provide a complete inventory and must not label a partial
page complete. Pagination can also span changes and is not an atomic snapshot.

At or below the local bound, each row is validated, including rows at the end of
the inventory. Every run must refer to the bound head and have a unique ID. A
same-name successful run from another integration does not satisfy an
integration-specific requirement. A valid matching run is classified as passed,
pending or failed; if no matching run exists in a valid complete inventory, the
requirement is missing. An oversized inventory, repeated ID or wrong-head row
makes coverage unknown, so the explanation contains no invented missing
blocker.

The capacity regression test exercises the real required-check reader
composition, head revalidation and ShipReady explanation with 999, 1,000 and
1,001 rows. It checks both forward and reverse ordering, matching and absent
requirements, and invalid rows at the boundary. It uses local readers and does
not contact GitHub or establish live pagination behavior.
