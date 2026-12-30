# FrontendForge Jest JSON evidence

`normalizeFrontendJestReport` maps an already decoded, bounded Jest JSON result to
the existing `NormalizedJunit` shape. The caller supplies a report ID, installation,
repository, immutable head, expected current evaluation scope, trusted absolute checkout root, tool version, tier and
optional changed files. Those values are attestations from the caller; JSON fields
cannot establish execution or scope. Paths must resolve under the supplied root and
duplicate file paths are rejected.

The supported subset uses Jest's `success`, `testResults` file `name` and `status`,
`assertionResults` `ancestorTitles`, `title`, `status`, and `failureMessages`, plus
the report and suite counters. Every supplied aggregate is required and must agree
with this subset. `pending` and `todo` assertions become skipped cases. A failed
suite with no assertion results contributes no individual test case, so startup and
hook failures cannot be attributed to a particular assertion. Empty runs are
represented by an empty normalized case list. The adapter does not carry stack
traces, load Jest plugins, or alter Vitest handling.

`associateFrontendJestTests` takes independently verified finding links by normalized
case index. It rejects passed or skipped cases and duplicate file/name identities;
same titles in different files remain distinct. Only these explicit links can be
passed to `evaluateFrontendCi`, which may promote a matched failure or error to
`test_reproduced`. The adapter does not authenticate the caller, verify an
association, connect to GitHub, or infer test coverage from names or paths.

The format is a deliberately narrow Jest JSON subset. Producer variants with
different or omitted counters, file statuses, or assertion fields are unsupported;
the caller must adapt them to this contract before normalization. Matching
associations and complete current-head CI snapshots remain responsibilities of
trusted integration code.
