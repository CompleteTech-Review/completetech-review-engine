# LocaleGuard review contract

The existing manifest declares the scope, evidence sources and the
`locale-guard-review-rubric@0.1.0` reference; the interview rubric also exists.
This offline review contract supplies guidance and model output for that reference.
Manifest validation does not resolve the rubric.

| Scope                     | Review questions                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------- |
| Translation resources     | Are required keys present for supported locales? Are fallback and plural forms appropriate?             |
| Locale handling           | Are selection, negotiation, region variants and fallbacks consistent with supplied requirements?        |
| Formats and interpolation | Are ICU arguments and plural forms consistent? Are dates, time zones, numbers and currencies localized? |
| Unicode                   | Are normalization, combining characters and text boundaries handled without corrupting text?            |
| Right-to-left layouts     | Are direction, bidirectional text, alignment and directional layout assumptions correct?                |

| Actionable output                   | Finding type            | Maximum evidence level |
| ----------------------------------- | ----------------------- | ---------------------- |
| Missing translation                 | `missing-translation`   | `runtime_verified`     |
| Broken interpolation                | `broken-interpolation`  | `runtime_verified`     |
| Locale selection or fallback defect | `locale-handling-issue` | `runtime_verified`     |
| Locale-sensitive formatting defect  | `locale-format-issue`   | `runtime_verified`     |
| Unicode text handling defect        | `unicode-text-issue`    | `runtime_verified`     |
| RTL layout issue                    | `rtl-layout-issue`      | `runtime_verified`     |

These are ceilings, not evidence assignments. Without CI evidence the issue caps
findings at `static_tool`, and only a matching trusted static tool result supports
that level. The model schema accepts only `model_inferred`, even when context
mentions CI or tools. Higher levels require independently verified matching test
or runtime evidence. The schema rejects extra fields and verdicts; the existing
strict deterministic decision policy handles decisions. It cannot establish truth
or provenance. Missing requirements and evidence are unknown, not proof of a defect.

`buildLocaleGuardPrompt` preserves the shared PR context as its prefix and appends
the rubric. The caller must authorize and bind the context; the prefix check does
not do that. This permits compatible caching but neither configures it nor proves a
cache hit. The generic specialist stage does not resolve this rubric or use this
schema. Runtime owners must integrate the rubric, schema and trusted evidence
handoff and validate live caching and end-to-end reviews. Baseline tools, CI evidence
and evaluation are separate work. The original spec sections are unavailable;
this contract is a bounded offline interpretation.
