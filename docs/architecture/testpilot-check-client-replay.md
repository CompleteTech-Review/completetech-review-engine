# TestPilot head evidence with the Checks client

`apps/worker/test/testpilot-check-client.test.ts` exercises
`assembleTestpilotHeadEvidence` with the real `@ctr/github-app` head inventory
reader. Its injected transport answers every request locally, including the
installation token exchange and both pages of the check run listing. The fixture
uses synthetic credentials and never contacts GitHub.

The successful replay assembles 101 runs for one exact head across two Apps,
including a pending run, and verifies that the worker preserves each run's app,
status and head. In the same assembly, synthetic per-test LCOV reports map
changed lines to named test IDs and retain a zero-hit line as unknown. Separate
failure replays make page two return an HTTP error or a run for another head;
the inventory reader rejects both, so the worker exposes no partial check list
while the independently bound coverage remains available.

This covers offline request routing, pagination, response validation and worker
assembly against deterministic fixtures. It does not establish GitHub token
issuance, installation visibility, live API behavior, atomicity during
pagination, or production freshness and authorization. Those remain caller and
live-environment responsibilities; this replay makes no claims about required
checks or test execution.
