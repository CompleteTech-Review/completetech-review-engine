# SpecTrace sharded case coverage

`evaluateSpecTraceShardedCaseCoverage` joins a trusted expected shard inventory
with normalized JUnit reports and delegates authorized case observations to the
existing parameterized invariant evaluator. The caller supplies the current
review scope, one run ID and collection state per shard, and a roster assigning
each stable case ID and exact `(classname, name)` identity to one shard. Every
report carries its shard ID, run ID and scope. Shard scope must match the
current tenant, installation, repository and full head SHA; report run and
scope must exactly match that shard's inventory entry.

Case identities are admitted only from their assigned shard. A copy appearing
on a different shard is ignored and cannot fill the expected case. Repeated
observations inside the assigned shard remain visible as duplicates or
contradictory outcomes. A skipped or errored case cannot promote a finding; one
unambiguous failed Tier 1 or Tier 2 case can promote through the existing CI
evaluator. Report order does not affect the result.

`collection: "complete"` explicitly records a shard that finished with zero
report copies. This is distinct from an incomplete collection, which causes the
result to use the existing incomplete snapshot messaging. A complete empty
snapshot retains the existing no-CI-evidence messaging and adds the count of
completed empty shards to the bounded case explanation. Reports themselves are
normalized JUnit objects; this adapter does not parse XML or accept an empty
JUnit document.

Inputs are bounded to 100 shards, 20,000 roster cases, 100 report copies and
100,000 normalized test cases in total. Shard IDs and run IDs, expected
assignments, report provenance, and the global completeness claim must come
from a trusted caller. This function does not authenticate those claims,
discover shards, establish that a test ran, execute a runner, upload artifacts,
or wire the result into live SpecTrace presentation. The caller must build and
authorize the inventory for the reviewed head before calling it.
