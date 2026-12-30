# Result history read request snapshot

`readBoundResultHistory` captures the validated tenant, repository and pull
request binding, expected head SHA, required agent roster, current-head reader
and fixture reader before starting the fixture read. It passes the copied
binding to the fixture reader and uses the captured values for scope comparison,
head validation and projection after the asynchronous read finishes.

The current-head reader is called before and after the fixture read. Replacing
fields on the caller's request while the fixture is pending cannot change which
scope, head or required agents are validated. A response for a replacement
scope remains unavailable, and removing a required agent from the caller's
roster cannot make an incomplete current result appear complete. Stale rows
remain visible for valid snapshots and do not affect the current conclusion.

This is an offline request-snapshot guarantee. The caller still authorizes the
binding, and the injected readers do not provide persistence or live GitHub
authorization. Live race behavior remains unproven.
