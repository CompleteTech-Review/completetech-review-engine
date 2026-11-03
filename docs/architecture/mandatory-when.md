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
  `**` as a whole segment spans zero or more branches. Embedded `**` (for example `src/**foo`) is rejected instead of being
  treated as two separate `*` wildcards. A leading `./` and backslashes are normalized.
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

## Boundaries

This module only evaluates the condition. It does not decide whether the policy is
allowed to add or relax a condition, and it does not call a model. Policy resolution
remains responsible for producing the effective conditions, and the workflow router
remains responsible for adding mandatory agents to the selected set.
