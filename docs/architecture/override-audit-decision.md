# Audited exception decision for incomplete reviews

`authorizeOverrideAuditDecision` composes the existing verified review command
authorization with trusted target evidence and a restricted audit port. The
existing injected permission lookup remains the authority for the parsed
`override` operation. The target reader must attest that the exact review,
repository, pull request and current SHA are in a fail-closed `incomplete`
state. Blocking and non-blocking states, mismatched bindings and unavailable
evidence are denied or unavailable without a restricted audit write.

After command permission and target evidence match, the component persists the
actor ID, exact parser-preserved reason, review ID, repository, pull request,
head SHA and caller-supplied request ID through the restricted audit port. That
port must atomically return `duplicate` only when the request ID already names
the exact same record, and `conflict` when any field differs. A failed write
withholds the exception. The reason is not sent to the ordinary command audit
or interpolated into diagnostics. The component then reads the current binding
again and returns an exception decision only if actor, repository, pull request
and SHA still match.

The returned decision is an authorization receipt for a caller to consider; it
does not alter the underlying review state, check result, finding or GitHub
check. A consumer must treat it as bound to the returned review and SHA and
must not carry it to a later head. This module assigns no roles and defines no
audit visibility or retention policy. Those remain integration and owner
decisions.

Focused tests use in-memory ports to cover permitted and revoked authority,
exact reason persistence, stale binding after lookup, blocking and other
non-incomplete states, failed audit, exact duplicate replay and changed-reason
replay. They establish the component contract only; production target evidence,
atomic restricted audit storage, live permission revocation and GitHub
execution still require integration verification.
