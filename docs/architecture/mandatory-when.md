# `mandatory_when` evaluation

A policy may attach a `mandatory_when` condition to an agent. The condition decides
whether that agent must run for a particular pull request. Conditions are evaluated
against the changed paths, the pull request labels and the routing risk level.

## Condition

```ts
{
  paths: ['src/auth/**', 'src/**/crypto/**'], // optional
  labels: ['security'],                        // optional
  minimumRisk: 'high',                         // optional
}
```

Every configured dimension must match (logical AND). An omitted or empty dimension does
not constrain the condition. An entirely empty condition is unconditional.

- **Paths** are repository-relative, case-sensitive, and anchored to the whole path.
  `*` and `?` match within one segment (by Unicode code point, not UTF-16 code unit);
  `**` as a whole segment spans zero or more path segments. Embedded `**` (for example
  `src/**foo`) is rejected instead of being treated as two separate `*` wildcards. A
  leading `./` and backslashes are normalized.
- **Labels** match exactly against the pull request labels.
- **Minimum risk** is inclusive: a context at or above the configured level matches.
  The order is `low < medium < high < critical`.

## Routing decision

```ts
{
  context: {
    changedPaths: ['docs/readme.md', 'src/auth/session.ts'],
    labels: ['security'],
    risk: 'high',
  },
  mandatoryAgents: ['docs-reviewer', 'security-reviewer'],
  optionalAgents: ['test-runner'],
  evaluations: [
    {
      agentKey: 'docs-reviewer',
      mandatory: true,
      reasons: ['path:docs/**'],
      condition: { paths: ['docs/**'], labels: [] },
    },
    // ...
  ],
}
```

`context`, `condition` arrays, agent keys and reasons are normalized, deduplicated and
sorted. Re-evaluating the same logical inputs therefore produces the same decision
record regardless of object insertion order or input array order. The record contains
both the verdict and the reasons, so an audit can reconstruct why an agent was required
or skipped without re-reading the policy at a later SHA.

## Docs-only changes

`buildRoutingDecision` applies the docs-only default after evaluating conditions. When
every changed path is documentation, a mandatory `security-reviewer` evaluation becomes
optional with the reason `docs-only change`; no other agent is removed. A change is
docs-only only when there is at least one path and every path is a documentation file:
a Markdown, MDX, reStructuredText or text file, or an exact root documentation name
(`README`, `LICENSE`, `CHANGELOG`, `CONTRIBUTING`, `SECURITY`, `CODE_OF_CONDUCT`). A code
or configuration file under `docs/`, or a root file such as `README.sh` or `SECURITY.ts`,
is not docs-only. An empty path list fails closed and keeps the review.

Policy can force the review by passing its resolved `mandatoryAgents`:

```ts
buildRoutingDecision(conditions, context, {
  mandatoryAgents: resolvedPolicy.values.mandatoryAgents,
});
```

If the policy lists the security agent, the skip is not applied. The security agent key
defaults to `security-reviewer` and can be overridden with `securityReviewerAgent` for a
different specialist catalog. `applyDocsOnlySecuritySkip` is exported for callers that
already have a routing decision. `isDocsOnlyChange` is exported for callers that need the
classification without a full decision.

## Boundaries

This module only evaluates the condition and applies the docs-only routing default. It
does not decide whether the policy is allowed to add or relax a condition, and it does not
call a model. Policy resolution remains responsible for producing the effective
conditions, and the workflow router remains responsible for adding mandatory agents to the
selected set.
