# Framework lint rule selection

`selectFrameworkLintRules` connects the offline `selectToolConfigSource` decision
to `projectFrameworkLintEvidence`. The caller supplies an explicit trusted
inventory of configuration references and exact ESLint rule IDs, plus a trusted
execution fixture carrying the configuration reference used by that execution.
The resolver returns rule IDs only when the selected reference has exactly one
inventory entry and the fixture reports the same reference. Unknown repository
identity, unavailable configuration, duplicate inventory references and execution
mismatch produce an unavailable result.

For a fork, `selectToolConfigSource` chooses the platform reference and ignores
the repository reference. Resolving that selected reference against inventory
means repository-controlled configuration cannot replace the selected rules.
For matching base and head repository IDs, a trusted repository reference can be
selected and resolved in the same way. The resolver does not load configuration
contents or execute ESLint; inventory contents, reference trust and execution
attestation must come from trusted callers.

The selected rule IDs can be passed directly to `projectFrameworkLintEvidence`.
That projector validates the complete report, retains fatal parse errors, and
attributes diagnostics against the caller's changed files. This module does not
activate a sandbox, establish repository or head admission, persist provenance,
or change public package exports.
