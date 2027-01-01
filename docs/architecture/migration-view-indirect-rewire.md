# Migration view indirect origin rewire

`compareMigrationViewIndirectRewire` in `@ctr/evidence` compares complete,
caller-normalized before and after view inventories. It follows only explicit
direct links, using the full view relation identity and a stable output column
ID at each hop. For an unchanged public output name, ordinal and type, it
reports the old and new terminal table origins when those identities differ,
along with the deterministic chain on each side. Shared intermediate views are
resolved independently for each consumer.

Resolution is bounded to 1,000 views, 1,000 columns per view, 256 characters
per identifier and 32 links per path. A computed or unresolved expression,
missing target, inconsistent relation identity, cycle or path exceeding the hop
bound makes that path inconclusive. Direct output changes are left to
`migration-view-column-origin-drift`; an intermediate rename that preserves the
terminal relation and column identity does not produce an indirect finding.

This helper does not execute or parse SQL. Callers must establish that both
inventories are complete, that direct links are correct, and that stable
relation and column IDs refer to the same objects across snapshots. Its
`static_tool` evidence ceiling describes normalized structural comparison only;
it does not prove database behavior, migration execution or caller extraction
quality.
