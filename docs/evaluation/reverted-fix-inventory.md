# Reverted bug-fix intake: offline inventory

Issue #406 asks for license-compatible reverted bug-fix PR cases with expected
findings for the M1 disciplines. The engine repository already contains two
independently authored synthetic TestPilot examples inspired by public fix and
revert histories. They are not snapshots of the upstream PRs and do not establish
coverage of the M1 disciplines or satisfy the mined-corpus outcome.

| Local fixture                       | Recorded inspiration and rights                                                                     | Expected finding                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `fixtures/evaluation/behavioral-v1` | Flask #1996 and revert #2006; the existing intake notes record BSD-3-Clause at the revert revision. | Eager loading can fail during startup; preserve deferred loading at `src/start.ts:2`.   |
| `fixtures/evaluation/markdown-v1`   | Prettier #7178 and revert #7847; the existing intake notes record MIT at the revert revision.       | Removing all spaces joins words; preserve spaces within list text at `src/indent.ts:1`. |

The source links, revision identifiers, license links, and qualifications are in
[behavioral intake](behavioral-intake.md). Each fixture has one expected finding,
a severity, a rationale, a discipline label and a manifest matcher. Their tests
exercise admission and the labeled behavior or scoring. The recorded upstream
license information is not a determination that upstream snapshots may be added
to the companion corpus under its policy.

## Remaining work

The evaluation owners must obtain access to the companion corpus, its versioned
case format and license policy, and identify the M1 discipline coverage already
present there. The engine's loader accepts only the synthetic source identity; it
cannot admit a real PR snapshot. Its local fixture format is therefore not proof
that a mined case is accepted by the companion corpus or harness.

For each candidate, the evaluation owners should verify the fix and explicit
revert against the actual history, identify the relevant snapshot and license at
that revision, and establish compatibility with the companion corpus policy before
copying anything. Record source and revision provenance, applicable license and
attribution, the discipline, and an independently reviewed expected finding with
its location, rationale and evidence level in the authorized corpus format.
Exclude candidates with uncertain rights or unsupported provenance. Review the
resulting set for coverage of each M1 discipline and validate its labels through
the companion corpus checks. These steps and both acceptance criteria remain
open for the actual mined cases; no private corpus or live source was inspected
in this offline work.
