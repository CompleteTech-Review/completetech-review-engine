# App delivery listing

For the separate repository-scoped capture client and operator command, see
[PR snapshots](SNAPSHOTS.md).

From the repository root, build with `pnpm --filter @ctr/github-app build`, then run `node packages/github-app/dist/cli.js review` (or `planner`). In a production-only package created with `pnpm --filter @ctr/github-app deploy --prod --legacy <directory>` after building, run `node <directory>/dist/cli.js review`. The bin is linked only when installed as a dependency. This is a privileged tool for a trusted local operator. Configure only the selected app using `CTR_REVIEW_APP_CLIENT_ID` and `CTR_REVIEW_APP_PRIVATE_KEY_PATH`, or `CTR_PLANNER_APP_CLIENT_ID` and `CTR_PLANNER_APP_PRIVATE_KEY_PATH`. The path must be absolute and point to a regular readable RSA private key file of at least 2048 bits and at most 16 KiB. Nonblocking open rejects FIFOs on supported Unix systems; filesystem reads on stalled remote filesystems are not covered by the HTTP deadline. Protect the file and operator environment. Key contents are never command-line arguments. No generic GitHub credentials are used. GitHub.com is the only supported host; Enterprise and custom hosts are unsupported.

The command reads up to three pages of 100 delivery records and prints only ID, delivery time, status code and redelivery flag. It does not indicate whether more records exist. HTTP requests have a ten-second overall deadline and response bodies are limited to 256 KiB per page. Redirects are rejected. A local operator's access to the key is the authorization boundary; this is not end-user authorization. The command does not store delivery status, redeliver, poll, or create installation tokens. Registration, permission grants, rotation and actual live acceptance remain separate work.

GitHub documents [App JWT claims](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app) and the [delivery endpoint](https://docs.github.com/en/rest/apps/webhooks#list-deliveries-for-an-app-webhook). Accurate local time is required. Roll back by removing the package and its operator configuration. Removing a key or this client does not revoke a previously issued JWT.

GitHub’s [App API examples](https://docs.github.com/en/rest/apps/apps) include dotted client IDs; numeric App IDs are also accepted as issuers.

To reproduce the synthetic production-only proof, choose a new empty destination and run from the repository root:

```sh
pnpm --filter @ctr/github-app build
pnpm --filter @ctr/github-app deploy --prod --legacy /tmp/ctr-app-delivery-proof
node packages/github-app/test/production-proof.mjs /tmp/ctr-app-delivery-proof
```

The proof generates its own key and replaces fetch in the child process. It makes no GitHub request and does not prove registration or grants.

The modulus-boundary unit test simulates a parser reporting a low modulus on a generated 2048-bit key. It does not generate or exercise an actual weak RSA key; separate synthetic tests verify strong RSA signing and reject EC keys.

## Feedback signals

`@ctr/github-app/feedback-signals` exports `mapGitHubFeedbackDelivery`, `mapCommentReactions` and `mapAppliedSuggestion`, which turn GitHub activity on our published inline comments and reviews into `CapturedFeedbackSignal` values from `@ctr/core`. Each signal names the finding it is about; activity on objects missing from the caller's `PublishedFindingIndex`, and activity by bot accounts, produces no signal. Malformed payloads throw `FeedbackPayloadError`.

| GitHub source                                                              | Signal                                         |
| -------------------------------------------------------------------------- | ---------------------------------------------- |
| `pull_request_review_thread` resolved / unresolved                         | `resolve` / `reopen`                           |
| `pull_request_review` dismissed (one of our reviews)                       | `override` for each finding the review carried |
| Comment reactions `+1`, `heart`, `hooray`, `rocket` / `-1`, `confused`     | `thumbs_up` / `thumbs_down`                    |
| A human-authored commit that makes the anchored range equal the suggestion | `suggestion_applied`                           |

GitHub sends no webhook for reactions or applied suggestions, so callers read reactions from the REST reaction listing and provide both the file at the candidate commit and the replacement of the anchored range from that commit's parent diff for suggestion detection. The subpath keeps `@ctr/core` out of the dependency-free CLI entry points. A reaction listing is a snapshot: a reaction removed after an earlier poll is just absent, so the polling runtime must replace a comment's stored reaction signals rather than append to them, or a withdrawn reaction keeps its verdict. Webhook redeliveries reuse the delivery GUID, so their signals share an idempotency key with a later `occurredAt`; precision scoring counts them once at the earliest time. Empty (deletion-only) suggestion blocks are not detected. These are pure functions that make no GitHub requests; they are tested with synthetic fixture payloads only.
