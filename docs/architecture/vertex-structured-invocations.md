# Vertex Anthropic structured invocations

`packages/provider-runtime/test/vertex-structured-invocations.test.ts` exercises
direct structured `invoke` requests through `VertexAnthropicProviderAdapter` with
a local HTTP fixture and synthetic project, region, token, model, and response
content. The fetch stub accepts only the configured Vertex route and forwards the
request to the loopback fixture.

## What the test verifies

- The outgoing request carries the draft-7 JSON Schema under
  `output_config.format.schema`, uses `anthropic_version: vertex-2023-10-16`,
  omits the model from the body, and routes to the configured project, region,
  model, and `rawPredict` method. The response and adapter retain the
  `vertex-anthropic` identity.
- Nested arrays are accepted for a valid response. Missing a required nested
  property, returning a wrong scalar inside an array, or returning malformed
  JSON produces a typed `output_invalid` failure. Public error surfaces do not
  include the response text or its sentinel.
- A schema that cannot be encoded produces `invalid_request` without calling
  authorization or the transport. A later valid invocation succeeds, showing
  that rejected responses do not poison later requests.
- Each response fixture uses one transport request; there is no retry or repair
  invocation. The unencodable schema uses no transport request.

## Local verification

Run this test together with the existing Vertex route suite using one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/vertex-structured-invocations.test.ts test/vertex-anthropic.test.ts --maxWorkers=1
```

All inputs and responses are fictional, and the fixture is local. This test does
not exercise Google Cloud, establish terms or region approval, or prove live
Vertex conformance.
