# ModelGuard evaluation dataset binding

`assessModelGuardEvaluationDatasetBinding` is a private offline adapter over the
normalized DeepEval metric verdict adapter. Each trusted roster association and
normalized result must carry opaque dataset version and case revision identities.
A result contributes only when both identities, the case ID, evaluator revision,
and metric ID match an association. This prevents a retained case ID from binding
a changed case, and prevents an identically named case in another dataset from
contributing a verdict. The metric adapter still handles thresholds, conflicting
duplicate observations, evidence references, and finding promotion.

Associations must already be trusted by the caller. The adapter checks repository,
installation, and reviewed head scope through the downstream metric contract, and
preserves stronger existing finding levels. It does not authenticate a roster,
inspect prompts or outputs, accept customer keys, execute scoring, or make network
calls. Strict normalized schemas reject missing version metadata and extra payload
fields.

The bounded local fixtures cover changed case revisions with retained IDs,
identical cases across datasets, absent revision metadata, conflicting duplicate
rows, unrelated dataset failures beside a valid below-threshold case, stale scope,
empty evidence wording, and preservation of a stronger finding. These fixtures do
not establish the trustworthiness or provenance of a live roster or run. A caller
must supply and authorize the roster and bind the normalized run to the reviewed
repository, installation, and head before using this adapter. Live CI integration
and external execution remain open.
