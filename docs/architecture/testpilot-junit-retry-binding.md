# TestPilot normalized JUnit retry binding

`bindTestPilotJunitRetries` joins normalized JUnit cases to caller supplied
TestPilot retry identities. Every binding names a run, suite, test, attempt,
report ID and report case index. The caller also supplies independently trusted
expected JUnit class and case names; both must exactly match the indexed case.
Display names, file paths and changed lines do not establish an association.

Report and case identities must be unique, every binding must resolve to one
report case, and all report scopes must match the requested installation,
repository and reviewed head. The adapter sends the normalized outcomes and
trusted retry identities to `projectTestPilotRetryOutcomes`, which checks
complete attempt numbering and the terminal attempt before projecting outcomes.
Earlier failures therefore do not override a passing or skipped final attempt.
An errored JUnit case is distinct from an assertion failure and withholds the
projection. Failure text is accepted as normalizer metadata but is never copied
into retry history or outcome evidence. Existing stronger finding evidence is
preserved by the established TestPilot assessor.

These bounded local fixtures cover duplicate names across suites, case index
lookup, reordered reports and cases, final skipped and recovered attempts,
errors, stale scope, incomplete histories, and preservation of stronger
findings. They do not authenticate the caller, prove that the expected case
metadata or complete attempt inventory is authoritative, parse XML, or verify
that a report came from the claimed test run. Those trust and completeness
checks remain caller responsibilities. No network access, external execution,
or public API integration is provided here.
