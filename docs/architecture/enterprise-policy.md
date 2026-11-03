# Enterprise policy as code

Enterprises can attach OPA/Rego rules to review actions. The platform combines the custom
decision with its own policy using a tighten-only contract: a custom `allowed: true`
cannot override a platform denial, while a custom denial always wins. Evaluation failures
fail closed.

## Contract

`evaluateEnterprisePolicy(baseDecision, request, evaluator?)` returns:

```ts
{
  allowed: boolean,
  reasons: string[],
  enterprise: {
    evaluated: true,
    allowed: boolean,        // raw custom decision
    reasons: string[],
    ruleId?: string,
    failedClosed: boolean,
    evaluatedAt: string,
  } | null,
}
```

- The effective `allowed` is `base.allowed && enterprise.allowed`.
- A custom denial contributes its reasons; duplicate reasons are removed.
- No evaluator means the base decision is unchanged and `enterprise` is `null`.
- An evaluator exception, timeout, non-2xx response, missing result or invalid decision
  produces `allowed: false`, a generic failure reason and `failedClosed: true`.
- The enterprise evaluation record is part of the returned decision and can be recorded
  with `recordEnterprisePolicyDecision`.

The request carries `action`, `tenantId`, `repository`, `risk`, `labels`, `changedPaths`
and a metadata-only `attributes` object. Do not put prompts, source bodies, credentials or
other secrets in `attributes`; they are sent to the enterprise policy service.

## OPA REST adapter

`OpaRestPolicyEvaluator` in `@ctr/review` posts `{ "input": request }` to
`<url>/v1/data/<policyPath>` and returns the `result` document. The default policy path is
`ctr/enterprise`.

```ts
const evaluator = new OpaRestPolicyEvaluator({
  url: process.env.OPA_URL ?? 'http://opa:8181',
  timeoutMs: 5000,
  headers: { authorization: `Bearer ${process.env.OPA_TOKEN}` },
});

const decision = await evaluateEnterprisePolicy(baseDecision, request, evaluator.evaluate);
```

The adapter validates the policy path, requires a positive timeout, and propagates HTTP,
timeout and response-shape failures to the fail-closed combiner.

## Example Rego

```rego
package ctr.enterprise

default allowed := false

allowed if {
  input.action != "review.publish"
}

allowed if {
  input.action == "review.publish"
  input.attributes.security_approved == true
}

reasons contains "publishing requires an approved security review" if {
  input.action == "review.publish"
  not input.attributes.security_approved
}
```

OPA at `/v1/data/ctr/enterprise` returns the `allowed` and `reasons` document. A custom
`allowed: true` cannot relax the platform decision; only a denial tightens it.

## Recording

`recordEnterprisePolicyDecision` records:

- counter `ctr.enterprise_policy.evaluations` with `allowed` and `failed_closed` attributes;
- structured `enterprise.policy.evaluated` log with run/tenant IDs, effective and raw
  decisions, failure mode, rule id and reason count.

The log does not include the raw reason text or request attributes.

## Tests

The core tests cover allow/deny combinations, base-denial cannot be relaxed, reason
deduplication, empty denial reasons and fail-closed exceptions. The review tests cover the
OPA request shape, non-2xx/missing-result/configuration failures, a real loopback
OPA-shaped HTTP endpoint, and recording counters/logs.

## Examples

Ready-to-run Rego examples for common enterprise rules are in
[`policies/examples/`](../../policies/examples/README.md). They cover publishing approvals,
critical-risk approval, provider allowlists and docs-on-public-API changes, with OPA tests
for both allow and deny paths and recorded reasons. Each package exposes a `decision`
object containing exactly `{allowed, reasons}` for the adapter; set `policyPath` to the
package plus `/decision`. The CI `OPA policy examples` job installs pinned OPA v1.12.3 and
runs `opa test policies/examples --verbose`; locally use
`OPA_BIN=opa bash scripts/test-policies.sh`.
