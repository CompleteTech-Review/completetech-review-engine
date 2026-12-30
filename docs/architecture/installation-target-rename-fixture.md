# Installation target rename fixture

This note records the repository-side behavior exercised by
`packages/db/test/installation-target-rename.pg.test.ts` through
`startInstallationLifecycleFixture` and its restricted installation control
login. It is a disposable PostgreSQL fixture result when that gated test runs,
not evidence of a live GitHub delivery or production installation rename.

The test first applies a complete active observation containing two repository
IDs, `301` and `302`, under owner prefix `installation-org`. A fresh complete
observation keeps the numeric organization owner ID (`42`), installation ID
(`101`), App ID (`201`), repository IDs, branches and archive flags fixed, and
changes both full names to the `renamed-org` prefix. Admin readback checks each
repository ID and full name, tenant ID, organization ID and Review installation
association. The test then replays the same delivery and observation and checks
that the rows remain identical and the lifecycle revision remains `2`.

A subsequent fresh delivery with repository owner ID `43` is rejected. Readback
checks that the failed observation changed neither repository rows nor revision.
The unchanged numeric owner ID is therefore part of the rename identity boundary;
the changed full-name owner prefix alone is accepted by this repository-side
reconciliation path.

The current lifecycle observation contract carries account ID and each
repository's owner ID and full name, but it has no organization login field.
Accordingly, the test verifies repository names and tenant/organization/
installation associations only. It does not claim or verify an organization
login update; the organization row's stored login is outside this observation
contract.
