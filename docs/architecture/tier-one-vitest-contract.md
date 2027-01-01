# Tier 1 Vitest contract

`packages/evidence/test/tier-one-vitest-contract.test.ts` exercises the local
Vitest JSON acceptance boundary through `normalizeToolJson`. Synthetic producer
reports are paired with independently supplied execution origin, trusted tool
version and Tier 1 provenance, repository root, and changed-file ranges.

The local matrix covers passing, failing, skipped, pending-as-skipped and todo
assertions; suite-level failures with and without assertion failures; absent
execution versus a completed zero-test report; consistent and contradictory
counters; malformed statuses; and source path, line and changed-line attribution.
It checks that executed reports receive test evidence and that a caller-claimed
origin remains advisory. Pass, fail and skip outcomes are compared with equivalent
JUnit cases. Vitest todo and suite errors remain explicit distinctions because
JUnit has no corresponding todo status and represents suite errors separately.

This is offline normalizer contract coverage. It does not launch Vitest or prove
that an external customer runner produced, bound or uploaded a report. Runner
execution attestation, producer compatibility across supported Vitest releases,
and the customer CI integration remain dependent on the external runner. Upload
protocol and tool inventory are outside this contract.
