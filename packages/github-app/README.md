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

## Aggregate check runs

`createCheckRunClient(binding)` writes check runs for one repository. The trusted
binding names the App, its numeric App ID, the installation and the repository. Each
client mints an installation token that requests only `checks: write` for that one
repository and rejects a token response that grants anything else (other than
`metadata: read`). `create` sends `POST /repos/{owner}/{repo}/check-runs` (expects 201)
and `get` and `update` send `GET` and `PATCH` to
`/repos/{owner}/{repo}/check-runs/{id}` (expect 200). Responses must belong to the
bound App, include a run marker (`external_id`), carry a full head SHA and a known
status, and have a conclusion only when completed. Writes must echo the status and
details URL sent. Create must also echo the name and marker. A completing update
must echo the exact conclusion. The lifecycle uses a GET to verify the run's
identity and prior status before every update. Callers of the transport's
`update` method directly are responsible for that preflight. Redirects are blocked, bodies are capped at 1 MiB, and
each request has a ten-second deadline. A rejected write reports its HTTP
status and any integer `Retry-After` seconds; the client never retries on its own.

The sequencing (queued, then in_progress, then completed with a conclusion) and the
dashboard `details_url` live in `@ctr/review` (`createAggregateCheckLifecycle`), which
accepts this client as its writer. Completion takes the composed check and its
run ID together. Once the lifecycle hands off a write to the transport, a failure
blocks further writes in that instance and requires reconciliation before resuming.
The caller owns durable send intent and reconciliation across restarts. Tests exercise the
transport against a loopback HTTP server with synthetic App credentials.
