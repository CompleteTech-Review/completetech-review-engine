# Offline fusion turn projection

`runFusionTurnProjection` bridges the review package's `runFusionRubrics` request
builder to core's `splitFusionResults` projection. The caller supplies the
reviewed 40-character lowercase head SHA. The runner validates the manifests and
rubric sections, then the bridge copies ordered membership from those constructed
sections before invoking one injected synthetic turn.

The returned group response is split against that captured member list and the
caller's pinned head. Results may arrive in any order; output records follow the
validated section order. Missing and failed members remain explicit, and findings
must match both their declared owner and the pinned head. A callback can mutate
the request it receives, but that cannot change the captured membership used for
projection. Cancellation is checked again when the turn resolves. Invalid
attribution rejects the call and is never retried.

This is an offline helper only. It does not register groups, persist responses,
choose fallback behavior, or decide costs. Its caller remains responsible for
providing the reviewed head and already authorized fusion input.
