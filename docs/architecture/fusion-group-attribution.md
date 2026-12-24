# Fusion group attribution

A run agent may omit its fusion group. When present, its group must belong to the
same tenant and review run, and its manifest must be a member of that group.
Composite foreign keys enforce these relationships independently of row-level
security and serialize attribution with changes to the referenced group or member.
A referenced group cannot be reassigned to another run, and a referenced member
cannot be removed or reassigned. Unreferenced groups and members can still change.

Migration 0061 validates existing rows without rewriting them. It fails atomically
if historical attribution is inconsistent; investigate and reconcile such records
before retrying rather than silently inventing membership or changing lineage.
The downgrade removes these constraints without deleting or modifying records;
subsequent writes under the older schema are not protected by these invariants.
