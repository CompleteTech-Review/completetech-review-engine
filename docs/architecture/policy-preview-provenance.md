# Dashboard policy preview provenance

The fictional repository policy example resolves its current repository file and
organization fixture with `resolveRepositoryPolicy`. Resolver-backed rows use the
resolved effective value and that field's provenance: mandatory agents, approved
providers, verifier requirement, review-unit budget and confidence threshold. The
repository omits agents, providers and verifier, so those values come from the
organization fixture. Its budget and confidence threshold tighten the inherited
organization policy and therefore show the repository file as their source.

The file limit, preset and risk label are fixture-only because the policy resolver
does not resolve those settings. The fixture shows a 12-file limit against its
example 20-file ceiling. These labels and numbers do not come from repository or
tenant data.

The current value table and both offline change previews are built from the same
inherited fixture. An allowed proposal adds an optional agent while retaining
mandatory agents. A blocked proposal that removes the mandatory security agent
reports the resolver field and continues to display current effective values;
proposed values never replace them. The preview performs no policy writes and
reads no tenant state. It is illustrative and does not authorize a production
change.
