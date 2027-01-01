# Provider connection preview result isolation

The dashboard provider connection example is a local simulation. Its fictional
model references use the same `{ modelId, modelVersion }` shape as
`POST /provider-connections/test`, and its response mapping follows that route's
fixed `{ status: 'passed' }`, `access_denied`, and `probe_unavailable` outcomes.
The preview does not call the route, change a connection, store credentials, or
persist results.

Each simulated attempt displays one of three fixed accessible messages: pending,
passed, or unavailable. Denials, unavailable responses, malformed results, and
thrown errors all display the unavailable message. Response fields and exception
messages are never inserted into the rendered markup.

Completion applies only while both the selected model reference and the latest
attempt still match. Changing model or version invalidates in-flight work, and a
retry supersedes an older attempt for the same reference. This keeps delayed
results from being presented as the result for a different selection.

This preview does not establish live provider connectivity or authorization. The
route remains an independently guarded server boundary as described in
[`model-registry.md`](./model-registry.md#optional-connection-test-http-boundary).
