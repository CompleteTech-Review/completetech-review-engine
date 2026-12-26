# DataSteward review contract

This offline replacement rubric corresponds to `data-steward-review-rubric` 0.1.0 in the existing DataSteward manifest. The original specification wording and owner approval are not established. Review changed code against the available context, identify affected data and locations, explain impact and propose a concrete correction. Missing context is unknown, not proof of a defect or compliance.

- Ingestion: validate inputs, schema, completeness, duplicates and rejected records at entry points.
- Transformations: check mappings, validation, loss, correctness and data-quality assertions across processing steps.
- Lineage: trace sources, derived datasets and downstream copies; identify gaps that affect a concrete quality or deletion path.
- Classification: compare available classification rules and handling with the data involved; do not invent categories or obligations.
- Retention: compare configured expiry and enforcement with an available approved schedule, including exceptions and downstream copies.
- Deletion: trace requests and expiry through primary stores, derived data, queues, caches and other known copies, including failures and retries.

| Actionable output                                                     | Finding type          | Maximum model evidence |
| --------------------------------------------------------------------- | --------------------- | ---------------------- |
| Incorrect, missing or corrupted data from ingestion or transformation | `data-quality-defect` | `model_inferred`       |
| Retention behavior conflicts with an available approved schedule      | `retention-gap`       | `model_inferred`       |
| A known deletion path fails to remove an applicable copy              | `incomplete-deletion` | `model_inferred`       |

`dataEvidence` describes the observed data flow and supporting context; it does not prove execution. These ceilings apply to this model-output contract. Stronger levels require independent trusted evidence through the existing evidence pipeline. Model-inferred findings are advisory under default policy. An unknown schedule or copy alone is not proof of a violation; seek owner clarification.

`buildDataStewardPrompt` places the unchanged shared PR context first, before specialist instructions. The marker check does not authenticate it: the caller must verify tenant, run, head, digest and authorization. The template neither configures provider caching nor proves a cache hit. `DataStewardFindingSchema` extends the shared finding with a finding type and data evidence, enforces the agent, open status and model evidence, and rejects unknown fields including verdicts and decisions. Deterministic policy owns decisions.

The generic stage does not resolve this rubric or enforce this extension, and expects `findings` while the manifest declares `specialist-finding`. The runtime owner must reconcile the output contract and integrate the versioned rubric and schema at the stage boundary, then validate provider caching. Tier 0 collection, enhanced CI ingestion and evaluation are separate work. No live review was performed.
