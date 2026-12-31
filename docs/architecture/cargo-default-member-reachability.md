# Cargo default-member reachability

`compareCargoDefaultMemberReachability` compares two previously decoded Cargo
metadata observations using the existing `projectCargoWorkspaceGraph` projection.
It does not invoke Cargo, infer command-line flags, read files, or mutate inputs.

Both observations must explicitly include `workspace_default_members`. The helper
walks workspace dependency edges from the declared roots and compares the union
of reachable crate names. Edges with a normal or build dependency kind count;
edges whose kinds are all dev are excluded because dev dependencies are not
included in a default build. Missing dependency-kind facts make the comparison
inconclusive. A former default root that remains reachable from a
head root is reported as `removed_default_root_still_reached`; a surviving crate
that is no longer reachable is reported as `surviving_crate_unreachable`. Each
record includes a shortest prior route, with code-unit ordering selecting among
equal length routes. Crates removed from the head workspace are not described as
coverage losses.

Missing default-member facts, unresolved roots, incomplete graph resolution, or
multiple observed versions of a workspace crate make the comparison
inconclusive and suppress loss records. Inputs and output are bounded to 1,000
workspace members and losses. Results have a `static_tool` evidence ceiling.

The helper verifies only structural reachability in the supplied metadata. It
does not establish how Cargo selected defaults for a command, authenticate either
observation, prove tool execution, or integrate with a sandbox normalizer. Those
claims remain unverified pending sandbox integration and trusted provenance.
