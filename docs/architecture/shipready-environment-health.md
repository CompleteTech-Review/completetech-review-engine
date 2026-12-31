# ShipReady per environment health

`collectShipReadyEnvironmentHealth` composes the existing offline
`collectShipReadyEvidence` collector for a caller supplied deployment roster.
Each roster entry carries its environment name, review scope, expected artifact
digest, provenance, release inventory, and required evidence names. A separate
injected reader is selected by environment and receives that environment together
with the expected installation, repository, head, and artifact digest.

An observation is accepted only when its environment, scope, and artifact digest
match that exact request and its timestamp passes the existing freshness check.
This means the same digest deployed to two environments still requires two
independent matching observations. A swapped response, an old deployment of the
same artifact, a stale or future timestamp, a missing reader, or a rejected read
leaves that environment's health unknown. Failures are isolated per environment;
one successful read cannot satisfy another environment.

The returned environments are sorted by environment name. Each retains the
existing provenance, required release evidence, and health assessment. The summary
also lists missing required evidence and unknown provenance, health, or incomplete
inventory evidence with the environment that owns it. An empty roster returns
empty summary arrays; an entry with no required evidence returns an empty evidence
list while still assessing its provenance and health.

This is an offline composition over injected readers. It adds no deployment API
calls or release gate policy and does not activate live integration. Callers remain
responsible for authorizing each reader, verifying provenance, and supplying the
correct deployment roster. Local synthetic tests do not prove live deployment
identity, authorization, or source freshness.

Before invoking any reader, the collector snapshots every roster entry's nested
scope, required evidence names, provenance, release evidence, artifact digest, and
the reader selected for its environment. Requests, empty-roster handling, evidence
assessment, and returned environment identities all use that captured deployment.
This boundary prevents a delayed read or a synchronously mutating earlier reader
from changing what a later environment is assessed against. A missing evidence item
in the captured roster remains missing even if the caller later adds it; an empty
required roster remains empty. Returned scopes are independent copies of the
captured scopes.
