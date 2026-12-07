# 0011 — Ambiguous publication credential continuations

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-11-14 (accepted 2026-12-07)
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #1088

## Authority and context

The current program instruction delegates implementation and documented project
decisions to the orchestrator. This is that delegated engineering decision (same
form as [ADR 0012](0012-provider-source-activation-boundary.md)), not a separate
human approval or recovery of unavailable source specification #236.

The publication sanitizer can encounter a credential assignment header in removed
markup, followed by another removed node and quoted or composite text. For example:

```text
<!--password=--><span title="private"> "ordinary evidence" SENTINEL
```

The comment contains a pending `password=` assignment. The span can be interpreted
as a removed whole value followed by unrelated evidence, or as formatting before
a quoted credential value. Its independently closed `title` attribute does not
establish which interpretation the author intended. Conservatively redacting
`ordinary evidence` while retaining `SENTINEL` trades a bounded, visible loss of
unrelated quoted evidence against preventing credential disclosure.

## Decision drivers

- Avoid publishing a possible credential from model- or tool-derived review text.
- Preserve useful unrelated evidence when a value boundary is established.
- Keep parser ownership, input limits and fail-closed work bounds explicit.

## Options considered

| Option                                           | Benefits                                                                            | Costs and risks                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Preserve the following quoted text               | Retains potentially useful evidence                                                 | Publishes a credential when the intervening node is a formatting gap |
| Conservatively redact the ambiguous continuation | Protects the possible credential and preserves evidence after its closing delimiter | Can remove unrelated quoted or composite evidence, as in the example |
| Omit the entire publication unit                 | Avoids a partial disclosure                                                         | Loses more context than the bounded continuation redaction           |

## Decision

Conservatively redact ambiguous quoted or composite continuations after a
parser-owned pending credential header (fail closed).

This decision applies when a parser-owned pending credential header in removed
markup can continue through removed neutral formatting nodes into a following
value. It does not treat a complete empty or closed credential attribute as an
open header. A separately established whole removed URL or email value occupies
its slot and preserves following evidence. The sanitizer retains unrelated
evidence (such as `SENTINEL`) after the matched value.

## Consequences

- **Positive:** a plausible credential continuation is not published merely
  because a formatting node was removed.
- **Negative:** unrelated quoted or composite evidence can be redacted when the
  source does not establish which interpretation was intended.
- **Reversibility:** changing the policy requires a replacement ADR and
  regression coverage for both credential privacy and evidence preservation.

## Evidence

The [publication sanitization contract](../architecture/publication-sanitization.md)
records the example and scope. Core and composed-publication regression tests
cover both the conservative continuation result and whole-value / closed-attribute
preservation controls.

## Approval

| Date       | Actor               | Action                                                            |
| ---------- | ------------------- | ----------------------------------------------------------------- |
| 2026-11-14 | Publication lane    | Proposed ADR 0011                                                 |
| 2026-12-07 | Delegated authority | Accepted (delegated engineering decision) — fail-closed redaction |
