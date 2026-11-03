# Policy-as-code examples

Ready-to-run OPA/Rego examples for common enterprise rules. Each example returns
`allowed` and `reasons`; the platform ANDs the result with its own decision, so these
rules can only tighten.

## Run

```bash
# Install OPA (pinned in CI as v1.12.3), then:
OPA_BIN=opa bash scripts/test-policies.sh
```

## Examples

| Package                                      | Rule                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------- |
| `ctr.enterprise.require_security_review`     | `review.publish` requires `attributes.security_approved`              |
| `ctr.enterprise.deny_critical_risk`          | critical-risk work requires `attributes.risk_approved`                |
| `ctr.enterprise.allowlisted_providers`       | an explicit provider must be in the enterprise allowlist              |
| `ctr.enterprise.require_docs_for_public_api` | an `api/` change needs a `docs/` change or `attributes.docs_approved` |

Each `*_test.rego` file exercises both the allow and deny paths and the recorded denial
reason. The CI `OPA policy examples` job installs pinned OPA and runs
`opa test policies/examples --verbose`.

## Input

```json
{
  "action": "review.publish",
  "tenantId": "tenant-1",
  "repository": "org/repo",
  "risk": "high",
  "labels": ["security"],
  "changedPaths": ["api/v1/reviews.ts"],
  "attributes": {
    "security_approved": true,
    "risk_approved": false,
    "provider": "anthropic",
    "docs_approved": false
  }
}
```

`attributes` is metadata only. Do not put prompts, source bodies, credentials or other
secrets in it; the OPA adapter forwards it to the enterprise policy service.

## Adapter path

The OPA adapter defaults to the data path `ctr/enterprise`. Each example exposes a
dedicated `decision` object so the result is exactly `{allowed, reasons}` and does not
include helper or `_test.rego` rules. Set `policyPath` to the example package plus
`/decision`, for example:

```text
ctr/enterprise/require_security_review/decision
```

Querying the package path itself returns the whole package document, which the strict
adapter schema rejects; the `decision` rule is the supported integration point.
