# Offline Helm webhook Service link review

`reviewHelmWebhookServiceLinks` checks normalized explicit `clientConfig.service`
references from `admissionregistration.k8s.io/v1` ValidatingWebhookConfiguration
and MutatingWebhookConfiguration documents against a projected Helm render
inventory. Callers bind each configuration to its template path and document
index and provide the ordered webhook targets from that document. Multiple
webhooks retain their zero based webhook index. URL targets are validated as
normalized strings and skipped because they do not refer to Kubernetes
Services.

Service matching uses the explicit client Service namespace when present and
otherwise the caller supplied effective render namespace. Configuration
namespace is never used because webhook configurations are cluster scoped. A
single exact `v1` Service match is `rendered`; multiple matching identities are
`ambiguous`; and a trusted external inventory can produce `external`. An absent
Service in a complete render is `absent` only when external inventory was
supplied. Without it, external availability is `unresolved`. Incomplete and
failed renders always produce `unresolved` outcomes.

Each outcome includes chart identity, configuration kind and name, template
path, document index, webhook index, effective Service identity, and
`static_tool` evidence level. A unique rendered match also includes its Service
template path and document index. Missing or mismatched configuration source
coordinates, duplicate configuration references, malformed normalized targets,
and duplicate external identities are rejected. Duplicate rendered Services
are preserved as ambiguous evidence instead of selecting one.

Inputs must already be normalized; the helper does not decode YAML, run Helm,
send requests, inspect certificates, verify admission behavior, or contact a
cluster. The caller is responsible for trusted extraction, render identity and
completeness, and external inventory scope. The helper compares only explicit
service targets and does not resolve URL destinations or infer runtime
reachability. Results are bounded to 10,000 inventory resources, configurations,
external identities and webhook outcomes and have a `static_tool` evidence
ceiling.
