# JourneyWise final retry artifacts

`assessJourneyFinalRetryArtifacts` is an offline adapter for bounded normalized
Playwright attempt metadata and opaque artifact references. Retry chains are
grouped by project and test ID within the supplied installation, repository and
reviewed head. Every chain must contain the declared attempt count, unique
attempt IDs and numbers, and one consistent caller-designated final attempt ID.
Delivery order does not select the result. Only the designated final attempt and
artifacts that match its attempt ID, status and finding link reach the existing
JourneyWise trace assessor. Earlier failed attempts cannot reproduce a finding
when the final retry passed. A missing final artifact leaves the finding at its
existing evidence level, and stronger existing finding evidence is retained.

The input accepts metadata and bounded opaque references only. Artifact bytes,
screenshots, traces and archives are never read or passed to a model. The
adapter requires each attempt, artifact and finding to match the caller supplied
installation, repository and reviewed head. Stale scope, duplicate identities,
incomplete retry inventories and inconsistent final markers are rejected.

These bounded local fixtures demonstrate grouping, selection, scope checks,
missing evidence wording and evidence-level preservation. They do not prove the
caller’s authorization, that a CI provider truthfully designated the final
attempt, that the normalized metadata came from Playwright, or that an opaque
reference resolves to authentic artifact bytes. No network access, external
execution, production ingestion or public API wiring is included. Those limits
remain for the authorized ingestion boundary and live provider integration.
