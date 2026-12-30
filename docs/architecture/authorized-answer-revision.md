# Authorized offline answer revisions

`reviseDraftFromAuthorizedAnswer` is the offline authorization boundary for an
answer driven draft revision. Its caller supplies trusted issue, repository,
issue author and actor identities, plus answer issue and actor bindings. The
answer must name the same issue and actor; its session and reference must be
present for the existing immutable revision helper to bind it to the prior
history.

The verified issue author may answer without repository write permission. Other
actors require a current permission observation for the exact actor and
repository, and `write`, `maintain` or `admin`. Unavailable, stale shaped,
mismatched and read only evidence is denied. The injected permission reader is a
trust boundary and must perform a fresh repository permission lookup.

Every decision is sent to the injected audit recorder before revision content is
produced. The bounded record contains issue, repository, session and answer
reference identifiers, permission metadata and the outcome; it contains no
answer or revision text. If audit recording fails, the result is unavailable and
the revision helper is not called. Denials likewise return no revision. An
accepted replay is audited and then uses the revision helper's stable answer
reference behavior, returning the already accepted version without appending a
second one.

The resulting draft carries no approval. An answer authorizes only this offline
revision operation; it does not approve the new version. Runtime comment
handling, GitHub writes and production persistence remain disabled. The tests
cover both command forms, author and writer authorization, denial and audit
failure cases, replay, bounded audit content and the absence of approval.
