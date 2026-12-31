# Tier scope readback

`validateTierReadback` binds explicit mapping pins to one tenant, organization,
repository and set of agent assignments. The caller supplies resolved groups and
each pin's `sourceScope`; this function does not resolve precedence or decide which
scope should win. An organization pin is inherited only when the pin explicitly
names that organization. Repository pins must name the requested repository, and
agent pins must additionally name the assigned agent.

Before any mapping store call, the function checks every requested mapping revision
against the trusted `ownership` inventory. Its key includes tenant, mapping ID and
version, and its value includes the owning scope. A missing revision, other tenant,
or swapped scope fails without reading a mapping. Mapping readback then checks the
exact mapping and pool versions in the pin. The returned immutable snapshot keeps
the source scope, mapping version, pool version and agent assignment for audit
consumers.

Each agent's voting group is checked separately with `validateIndependentPools`.
Within one group, canonical model identities cannot appear in separate voting
tiers, including through fallback members, and configured vendor pairs cannot
share provider fingerprints. Two separate agent groups are not merged into one
vote set.

The caller must provide complete, current ownership and model inventories for the
authenticated tenant, the intended organization and repository, every assigned
agent, all resolved pins and all selectable fallback members. This pure offline
readback cannot prove that those inputs came from an authoritative source, that
the caller is authorized, that assignments are current, or that inventory has not
changed concurrently. It does not infer inheritance, activate a mapping, choose a
provider, write registry records or create durable audit history. Production use
still needs trusted input composition and an authorized, serialized activation
boundary. No database or live deployment evidence is established by its unit tests.
