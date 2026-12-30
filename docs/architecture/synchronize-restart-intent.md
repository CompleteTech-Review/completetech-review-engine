# Synchronize restart intent

`SynchronizeRecoveryCoordinator` is an opt-in persistence boundary around the
offline `observeSynchronize` and `releaseSynchronize` decisions. An injected store
serializes transactions by tenant, repository and pull request and saves the entire
`SynchronizeState`: scope, ordering watermark, head, original deadline and released
flag. A newer observation uses the quiet period supplied for that observation;
replays preserve their stored deadline. `recover` lists pending states and passes
copies with their original deadlines to an injected rescheduler. The caller owns
timer delivery and clock consistency.

Releasing a matching timer writes the released watermark and an idempotent intent
in one transaction. Intent identity is derived from full PR scope, observation
order and head. A crash before transaction commit leaves both effects absent. If
commit succeeds but its acknowledgement is lost, retrying reads the released state
and cannot create another intent. The store must make state and intent writes
atomic, serialize competing transitions for a scope, and enforce uniqueness of the
intent key. A store that cannot provide those properties does not satisfy this
contract. The local transactional fake exercises commit failure and lost
acknowledgement across fresh coordinator instances.

The coordinator records intent only. It does not activate production scheduling,
admit an actual review run, modify usage ledgers, authenticate observations,
revalidate the current GitHub head or establish production durability. A concrete
durable store, trusted ordering source, scheduler integration and authorized
execution boundary remain owner work. Until those are integrated, the guarantees
are limited to the injected store contract and local tests.
