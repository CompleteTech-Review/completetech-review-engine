# Rechecking permission evidence for repeated commands

`authorizeReviewCommand` treats each call as a separate authorization decision. This offline test replays the same verified actor, repository, pull request and head through five invocations: an exact write grant for `/review full`, a downgraded full grant, unavailable evidence, a restored full grant whose audit fails, and an ordinary `/review` grant. Permission lookup is scripted per call, so an earlier positive result cannot supply authority to a later invocation.

The first full review's audit acknowledgement is held while the downgraded and unavailable full requests finish, the restored grant is withheld because its audit rejects, and an ordinary review succeeds with its own lookup and audit. The first result remains pending until its own audit is released. Assertions cover five exact lookup arguments and five sanitized audit records; records contain only operation and outcome, including the allowed record for the restored authority whose acknowledgement failed.

This verifies repeated-call behavior at the injected offline authorization boundary. It does not establish role selection, live permission retrieval, command execution, durable audit behavior or GitHub integration.
