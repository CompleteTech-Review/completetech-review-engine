# ArchUnit CI evidence

The ArchGuard declaration on main already lists ArchUnit as Tier 1; the JUnit
normalizer and head-bound evidence runtime also exist. They do not establish a
working ArchGuard CI integration. The upload endpoint accepts SARIF, not JUnit,
and the companion Action and customer CI runner are separate dependencies.
Check annotations are static-tool evidence and do not themselves prove a test
reproduced an architecture violation.

`assessArchUnitEvidence` assesses normalized JUnit reports for an authorized
installation, repository and head. Its caller must independently verify tool
execution and provenance, bind every report to that scope, establish a complete
and consistent snapshot, and verify that the exact class and test name correspond
to the finding. A supplied test name alone cannot establish that correspondence.
One failed test with that identity yields `test_reproduced`; duplicate identities,
passing, skipped and errored tests do not. An incomplete snapshot yields unknown;
an empty complete snapshot states that no CI evidence is available. The result is
advice, not a finding update or a card. It cannot establish runtime verification.

The integration owner must supply the trusted finding-to-rule association, wire
admitted reports and snapshot completeness to the review runtime and display its
result on the card and summary. The Action and runner owners must provide and
validate the customer CI upload path. Live execution and end-to-end authorization
remain unverified; no supported ArchUnit report format or trusted runner is
asserted by this offline example.
