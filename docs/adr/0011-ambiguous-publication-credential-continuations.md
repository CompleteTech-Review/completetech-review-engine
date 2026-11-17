# 0011 — Ambiguous publication credential continuations

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-11-14
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #1088

## Context

The publication sanitizer can encounter a credential assignment header in removed
markup, followed by another removed node and quoted or composite text. For example:

```text
<!--password=--><span title="private"> "ordinary evidence" SENTINEL
```

The comment contains a pending `password=` assignment. The span can be interpreted
as a removed whole value followed by unrelated evidence, or as formatting before
a quoted credential value. Its independently closed `title` attribute does not
establish which interpretation the author intended. The current implementation
redacts `ordinary evidence` and retains `SENTINEL`; an earlier preservation
assertion expecting that phrase to survive failed. This is a customer-visible loss
of evidence. Issue #1088 addresses publication of credential-bearing text; source
specification #236 is unavailable, so its intended resolution is not established.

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

Conservatively redact the ambiguous quoted or composite continuation.

This decision applies when a parser-owned pending credential header can continue
through removed formatting into that value. It does not treat a complete empty or
closed credential attribute as an open header. A separately established whole
removed URL or email value occupies its slot and preserves following evidence.
The implementation retains the unrelated sentinel after the matched value.

## Consequences

- **Positive:** a plausible credential continuation is not published merely
  because a formatting node was removed.
- **Negative:** unrelated quoted or composite evidence can be redacted when the
  source does not establish which interpretation was intended.
- **Follow-ups:** fresh independent security and preservation reviews of each changed
  candidate head are required before merge.
- **Reversibility:** changing the policy requires a replacement decision and
  regression coverage for both credential privacy and evidence preservation.

## Evidence

The [publication sanitization contract](../architecture/publication-sanitization.md)
records the example and scope. Core and actual-publication regression tests cover
both the conservative result and whole-value preservation controls. The historical
failed preservation probe was retained in the working review artifacts; it is a
failure demonstrating the tradeoff, not evidence of preservation. Independent
review findings are recorded with issue #1088. The owner delegated ordinary section decisions to the campaign coordinator; this
acceptance is made under that delegation. It is not a human approval, not a GitHub
review, and does not supply the unavailable specification #236.

## Approval

| Date       | Actor                                                                                     | Action                                                                                                                                                                                                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-16 | Campaign coordinator (claude-sonnet-5-5) under owner delegated section decision authority | Accepted: fail-closed redaction of ambiguous continuations. Rationale: disclosure of a possible credential is the worse failure; unrelated evidence loss is bounded and visible; replaceable by a later ADR with regression coverage for both properties. Not a human or GitHub approval. |
