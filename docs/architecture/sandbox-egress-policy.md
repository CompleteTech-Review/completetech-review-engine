# Sandbox egress policy contract

`evaluateSandboxEgress` is an internal offline decision helper for a future sandbox
proxy. A caller supplies a trusted policy revision, run ID, proposed destination and
purpose. Every request and redirect is evaluated as a separate call, and the result
echoes the run ID and policy revision so a caller can bind the decision to its
execution context.

A valid policy has a bounded nonempty revision and an explicit canonical HTTPS
origin for each of `vulnerability-database`, `package-metadata` and `pricing`.
Origins cannot contain credentials, path, query or fragment. Duplicate origins are
refused because they could assign one host to multiple purposes. Decisions compare
the parsed request origin exactly, including a nondefault port, and require the
requested purpose to match the policy entry. Unknown purposes, incomplete or
ambiguous policies, malformed requests and unknown destinations are denied.

Each denial is sent to an injected audit sink as a bounded record containing only
the policy contract version, validated run ID and policy revision, known purpose,
destination origin and fixed denial reason. The request query, fragment, user info
and body are never copied. The sink is best effort: an exception is contained and
the decision stays denied. Allowed decisions do not emit denial records.

The tests use synthetic origins, explicit ports, lookalike hosts, policy revisions,
unknown purposes, redirects and a failing recorder. This module performs no DNS
lookup, network request, redirect following, proxy configuration, host configuration
or enforcement. It supplies no real allowlist entries and does not establish
network isolation. The caller must authenticate the policy revision and run ID,
call this function for every redirect hop, and integrate it with a real proxy and
durable audit path. Owner approval of permitted real destinations and the denied
event contract remains open under issues #365 and #366; sandbox host isolation and
operational enforcement also remain separate work.
