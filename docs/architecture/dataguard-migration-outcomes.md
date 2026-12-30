# DataGuard temporary migration outcomes

`assessDataGuardMigrationOutcomes` adapts caller-normalized temporary database
migration steps to `assessDataGuardEvidence`. Each snapshot carries installation,
repository and head scope, a migration identity, stable step key, display name,
outcome, exact evidence reference and explicit finding IDs. A step key must be
unique within its migration; equal names or keys in different migrations remain
distinct because migration identity is part of the key. A normalized
`reproduced-failure` linked to a finding can support that finding at
`test_reproduced`. Passing steps do not reproduce findings. Setup failures,
skips and inconclusive outcomes are not reproduction evidence. The existing
assessor provides level assignment, evidence references and availability text.

Inputs are observations, not execution. Before calling the helper, a trusted
adapter must independently authenticate the GitHub installation, repository and
current head; verify migration and step identity and execution result; validate
snapshot completeness; and establish each finding-to-step link. This helper does
not execute migrations, inspect SQL, authenticate reports, verify runtime
behavior or publish cards. Migration outcomes remain test-level evidence; they
cannot establish `runtime_verified`. Tests use synthetic observations only.
