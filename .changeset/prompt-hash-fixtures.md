---
'@ctr/review': minor
---

Add prompt-hash keyed fixtures for the mock provider. `definePromptFixtures` maps each
provider request to one fixture by a versioned identity (`ctr-prompt-fixture/v1`) that
covers the model, the messages in order, the content, the output limit and the structured
output schema. `MockProviderAdapter` accepts a `fixtures` set in place of `respond`. An
unknown prompt fails with `MissingPromptFixtureError` and is never answered by a heuristic.
`FixtureReviewGateway` is an explicit bridge that runs the review pipeline from fixtures.
The default heuristic gateway is unchanged.
