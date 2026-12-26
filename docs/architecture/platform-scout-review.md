# PlatformScout review contract

The existing manifest already declares the scope, evidence sources and the
`platform-scout-review-rubric@0.1.0` reference. The separate interview rubric
also exists. This offline contract defines review guidance and model output for
that reference; manifest validation does not resolve it.

Review the declared support matrix and changed code or configuration. Identify
specific affected versions and conditions, explain user impact and propose a
concrete change. Treat absent or ambiguous support targets as unknown rather
than inventing a policy.

| Scope             | Review questions                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| Browsers          | Do changed features work in the declared browser families and versions? Are fallbacks present where needed? |
| Operating systems | Do OS-specific paths, commands or behavior work on declared targets?                                        |
| Runtime versions  | Are language and runtime features available in supported versions and build targets?                        |
| Devices           | Do capabilities or device-specific assumptions affect supported devices?                                    |
| Platform APIs     | Are APIs available and guarded in target environments? Is a suitable fallback or polyfill needed?           |

| Actionable output       | Finding type               | Maximum evidence level |
| ----------------------- | -------------------------- | ---------------------- |
| Compatibility failure   | `platform-incompatibility` | `runtime_verified`     |
| Unsupported API usage   | `unsupported-api`          | `runtime_verified`     |
| Polyfill recommendation | `polyfill-recommendation`  | `runtime_verified`     |

These are ceilings, not automatic assignments. Model output remains
`model_inferred`, even when it mentions a tool or CI. Without matching CI
evidence, the issue caps findings at `static_tool`; independently verified
matching evidence is required for any promotion. A recommendation is only
runtime verified when the relevant behavior and remedy are actually verified.
The model response schema rejects higher levels, unknown fields and verdicts.
It cannot verify truth, support targets or evidence provenance. The existing
strict decision input and deterministic policy decide outcomes; model findings
are advisory under the default policy.

`buildPlatformScoutPrompt` places the unchanged shared PR context first, followed
by the rubric, allowing a compatible provider to cache the prefix. The caller
must authorize and bind the context. This template does not configure caching or
prove a cache hit. The current specialist stage uses generic instructions and
findings; runtime owners must resolve the rubric, integrate this schema and
verify the trusted evidence handoff. Tier 0 tools, enhanced CI ingestion, live
provider caching and end-to-end reviews are separate work. The original spec
sections are unavailable, so this is a bounded offline interpretation.
