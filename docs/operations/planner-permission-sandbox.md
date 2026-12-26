# Planner sandbox permission test

The checked-in development manifest and its unit test already exclude Contents,
Pull requests and Checks write grants. They do not prove the registered App's
actual permissions. The manual `Planner sandbox permissions` CI workflow probes
GitHub with the planner installation's full granted permissions, restricted to one
sandbox repository. It attempts a new file, a COMMENT pull request review, and a
completed neutral check run. Only GitHub's explicit 403 `Resource not accessible
by integration` response passes; 404, rate limits, invalid requests, network errors,
and successful writes all fail. The three probes continue independently on failure.
A successful write is a security incident and may leave a file, review, or check in
the sandbox; investigate and clean it up with an authorized identity.

The App owner must register the separate development planner App, install it on a
dedicated disposable sandbox repository, and configure the `planner-permission-sandbox`
GitHub Actions environment. Configure its deployment branch rules to allow only the
exact `main` branch, and protect `main` with a branch protection rule or ruleset.
Restrict environment access and approvals to trusted operators. The workflow runs only on main and is manually dispatched; do not expose
these credentials to pull request code. Set environment variables `PLANNER_APP_ID`,
`REVIEW_APP_ID`, `PLANNER_CLIENT_ID`, `PLANNER_INSTALLATION_ID`,
`SANDBOX_REPOSITORY_ID`, `SANDBOX_OWNER`, `SANDBOX_REPOSITORY`, and `SANDBOX_PR`.
The last is an open pull request in that repository, created by a different identity,
with an accessible head commit. Set environment secrets `PLANNER_PRIVATE_KEY` and
`SANDBOX_READ_TOKEN`; the latter is a separate, read-only identity with repository
metadata, contents and pull request read access, used to verify the fixture and its
head commit. The App needs Issues write for the positive access check. No token or
private key belongs in the repository or logs.

Run the workflow after setup and after permission changes. The owner must confirm the
sandbox identity, fixture validity, branch protections and live App registration, and
review the run result. A passing local mock test or manifest test is not live proof.
GitHub may change denial responses; investigate any failure rather than accepting an
ambiguous response. CI execution and the live permission outcome remain unverified
until the owner supplies the environment and runs the workflow.
