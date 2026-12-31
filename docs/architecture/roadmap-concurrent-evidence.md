# Concurrent roadmap evidence isolation

`roadmap-concurrent-evidence.test.ts` exercises the existing
`runArchitectureRoadmapSmoke` fixture runner with the versioned workflow graph in
`workflow-architecture-roadmap-v1.json`. It starts two independent runs using
different change IDs and evidence text, while reusing issue and roadmap record
IDs. Each input also contains an unrelated record. Deferred synthetic handlers
control branch completion across both runs, and one handler mutates its own
evidence copy while the caller mutates project records and a change description
after dispatch. Handlers build their summaries after their deferred release, so
the assertions observe both caller mutations and in-flight branch mutations.

The successful case checks that neither mutation or interleaving changes another
branch's linked evidence, that joined summaries retain the correct specialist and
evidence IDs, and that each run's completion ledger independently replays to its
own graph. A second case rejects one specialist in one run while both specialists
in the other run complete; it checks the failed run's prevented join and finish,
and independently replays both ledgers. This is offline coverage using only the
versioned graph and synthetic deferred handlers. It performs no GitHub, project,
tenant or external service access, and does not establish live workflow or
authorization behavior.
