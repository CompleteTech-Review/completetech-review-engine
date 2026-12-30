# Deep resume output attribution

The offline fixture saves the successful deep and verifier outputs from two runs
with different pinned heads and distinct synthetic findings. At reconciliation,
the fixture checks each restored output against the head, specialist key and
manifest version pinned by the example workflow before using its evidence. A
different run's head, a changed specialist version, or deep and verifier outputs
swapped across their dependency slots fails reconciliation; the fixture produces
no decision and finish cannot run. The original outputs allow reconciliation and
finish to recover without repeating either specialist call.

The check is local to this fixture. The dispatcher does not authenticate restored
outputs or prove that they were saved with the supplied ledger. A caller restoring
workflow state must restore outputs that match the same pinned graph, execution,
head and completion ledger before dispatching reconciliation. Matching identity
fields alone do not prove provenance. This test uses in-memory synthetic state;
it does not add durable storage or production registration.
