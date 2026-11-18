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

## Write queue

`createWriteQueue()` paces GitHub writes per installation. Spec §4A is not in this
repository, so the limits come from GitHub's public
[secondary rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#about-secondary-rate-limits):
100 concurrent requests, 900 REST points per minute (most reads cost 1, most writes 5), 80
content-generating requests per minute and 500 per hour, and at least one second between
mutative requests.

Every POST, PATCH, PUT and DELETE counts as a write and as content-generating, including
check-run creates and updates, because GitHub does not list which endpoints generate
content. Each installation has its own FIFO queue. Writes run one at a time, at least one
second apart, and each takes a token from two buckets: 20 tokens refilled at 60 per
minute, and 100 tokens refilled at 400 per hour. Even from full buckets that allows at
most 80 writes in any minute and 500 in any hour. The one-second spacing estimates
300 points per minute for ordinary 5-point writes. GitHub also has endpoints with
undisclosed different costs and potentially lower limits, so neither this calculation
nor `requestPoints(method)` guarantees spare read capacity or admission by GitHub.
A write is charged when dispatched, whether it succeeds or
fails. Aborting before dispatch removes it without charge. `pause(installationId, ms)`
holds an installation's writes, for example after a `Retry-After`. More than 1,000 waiting
writes per installation are refused with `busy`.

The queue is in-process. It does not coordinate several workers that share an
installation, coordinate the global REST/GraphQL concurrency budget, or retry. Callers
must account for other clients and respond to actual rate-limit/retry headers; the
exported 100-request concurrency value is documentation, not a global semaphore.
While writes are waiting, its timer keeps the process
alive so they are not dropped on exit; a timer that only waits for buckets to refill does
not. Writes still queued when a process is killed are lost and were never sent. Retry-After handling and annotation batching are
separate work.

## Aggregate check runs

`createCheckRunClient(binding)` requires a trusted App identity, installation and repository binding. It requests exactly `checks: write` for one repository; only identical signing identity, App ID, installation, repository and permission scopes share cached credentials. It does not authorize tenant claims. Every token-mint POST and check POST/PATCH uses one process-shared installation write queue. Writes for an installation serialize and respect spacing and validated integer Retry-After seconds; installations retain independent budgets. GET requests remain unqueued. Credentials are checked at dispatch, and expiry triggers a separately queued mint before the check write. Cancellation or close removes waiting work. A 401 invalidates only the rejected exact-scope credential. HTTP failures and uncertain responses are never automatically retried. Responses are bounded to 1 MiB, redirects are refused, and each dispatched request has a ten-second deadline.

`createAggregateCheckLifecycle` in `@ctr/review` provides queued → in_progress → completed sequencing with the stable literal name `CompleteTech Review` and an HTTPS `/dashboard/runs/<runId>` details URL. This preserves the current publisher contract; issue #392's earlier Multi-Agent Code Review wording is superseded. Identity and prior status are verified before updates. Failed or invalid write responses block further writes until the caller reconciles state. Durable send intent, leases, restart reconciliation, application wiring and authorized dashboard serving remain separate integration work. Loopback HTTP and fake-clock tests use synthetic credentials and do not establish live GitHub acceptance.
