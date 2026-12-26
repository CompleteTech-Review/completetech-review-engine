# SupplyShield review contract

The `supply-shield-review-rubric` version `0.1.0` reviews manifests,
lockfiles, transitive dependencies, container images, SBOMs and third-party
actions. The instructions in `SUPPLY_SHIELD_INSTRUCTIONS` define the review
questions. Cite the affected subject and supporting observations, explain impact,
and recommend an actionable next step. Missing graphs, scans, provenance and
SBOMs remain unknown; absence is not a clean result.

| Finding kind             | Output                                                                                   | Maximum evidence level |
| ------------------------ | ---------------------------------------------------------------------------------------- | ---------------------- |
| `vulnerable-dependency`  | Affected package or image and advisory, with a remediation                               | `static_tool`          |
| `provenance-gap`         | Subject and missing or invalid provenance, with a verification or pinning recommendation | `runtime_verified`     |
| `upgrade-recommendation` | Subject and proposed upgrade with compatibility caveats                                  | `model_inferred`       |

These ceilings are conservative limits for this contract, not an assertion that
any evidence exists. A model turn can only emit `model_inferred`; validated,
matching external evidence and source attribution are needed for stronger levels.
The schema checks shape and ceilings, not truth or evidence provenance. An
upgrade recommendation is advice, not proof that an upgrade is safe. Provenance
verification at runtime requires actual matching authorized evidence.

`supplyShieldPrompt` places the exact shared context after the common system
instruction and before the specialist instructions, matching the existing
`shared-prefix-only/v1` stage ordering. The caller must authorize and validate
that context. This template does not enable a provider cache breakpoint or prove
a cache hit. The existing stage currently emits generic findings and does not
resolve this rubric or validate these extended fields. Runtime owners must wire
versioned rubric resolution, the extended output and trusted evidence binding
before using this contract in a live review. Provider owners must implement and
verify caching with an approved live provider. Tier 0 tools and evaluation remain
separate work.

The extension rejects unknown fields including verdicts. Narrative text is only
a finding body; deterministic policy computes decisions. The existing decision
input rejects a top-level verdict and does not read finding narratives as decisions.
