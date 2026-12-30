# ArchUnit report roster completeness

`assessArchUnitReportRoster` in
`packages/evidence/src/archunit-report-roster.ts` derives whether normalized
ArchUnit evidence is complete before delegating module attribution. The caller
must supply an independently authorized roster of exact `{ module, artifactId
}` pairs for the same installation, repository, and head SHA as the reports.

Each report identity must occur exactly once in the roster. Duplicate roster or
report identities, and reports outside the roster, fail with
`NormalizationError('invalid_provenance')`. Module and artifact attribution is
trusted caller data; XML fields never establish ownership. A missing expected
report makes the derived snapshot incomplete, so the result stays `unknown`
even when the expected module has no matching report. Upstream incompleteness
also stays incomplete. Only an exact roster match with upstream completeness
can establish absence or promote a finding. The expected module's reports alone
are passed to the existing assessor, preserving ambiguity within that module
while isolating same-named rules in sibling modules.

Inputs are bounded to 100 roster entries and 100 reports, with module and
artifact identifiers limited to 256 characters. The existing assessor also
limits aggregate normalized test cases to 20,000. Sorting report identities
before delegation makes output stable when inputs are reordered.

This is offline evidence evaluation. It cannot prove that an authorized roster
actually covers every customer CI artifact, that the normalized reports came
from compiled Java for the claimed revision, or that the finding-to-test
association is correct. Those depend on upstream authorization, admission, and
provenance. No Java is compiled and no module name is read from XML.

Focused test command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/archunit-report-roster.test.ts --maxWorkers=1
```
