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

`@ctr/github-app/feedback-signals` exports `mapGitHubFeedbackDelivery`, `mapCommentReactions`, `mapAppliedSuggestion` and the `extractSuggestion` helper, which turn GitHub activity on our published inline comments and reviews into `CapturedFeedbackSignal` values from `@ctr/core`. Each signal names the finding it is about; activity on objects missing from the caller's `PublishedFindingIndex`, and activity by bot accounts, produces no signal. Webhook and reaction actors with the reserved `ghost` login also produce no signal: [GitHub documents](https://docs.github.com/en/webhooks/webhook-events-and-payloads#the-sender-property) that this placeholder does not identify the person who caused an event. Reactions need only read access, so `mapCommentReactions` requires the caller's trusted `eligibleReactorIds` set (for example the PR author and collaborators verified with a permission check) and skips every other reactor; deriving that set is open under #782. A reaction whose `user` is null or whose account type is neither `User` nor `Bot` (for example `Mannequin`) is skipped without discarding the rest of the listing, and a commit author without a GitHub account (`authorId: null`) yields no suggestion signal. Suggestion detection relies on the caller's explicit human-authorship classification. Malformed payloads fail validation.

| GitHub source                                                              | Signal                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------ |
| `pull_request_review_thread` resolved / unresolved                         | `resolve` / `reopen`                             |
| `pull_request_review` dismissed (one of our reviews)                       | `override` for each finding (recorded, unscored) |
| Comment reactions `+1`, `heart`, `hooray`, `rocket` / `-1`, `confused`     | `thumbs_up` / `thumbs_down`                      |
| A human-authored commit that makes the anchored range equal the suggestion | `suggestion_applied`                             |

GitHub sends no webhook for reactions or applied suggestions, so callers read reactions from the REST reaction listing and provide both the file at the candidate commit and the replacement of the anchored range from that commit's parent diff for suggestion detection. The subpath keeps `@ctr/core` out of the dependency-free CLI entry points. Thread feedback requires one root comment with no `in_reply_to_id`; missing or ambiguous roots fail closed. This bounded mapper does not infer a root from an explicit null reply target.

Suggestion extraction supports comments of at most 65,536 UTF-16 code units with LF or CRLF line endings, plain prose and top-level fenced code blocks. The one actionable opening line must be an unindented triple-backtick fence immediately followed by `suggestion`, with only optional spaces or tabs after that word. Its closing fence must use backticks, contain at least three, and have no info string; up to three leading spaces and trailing spaces/tabs are accepted. CRLF replacement text is normalized to LF. Other top-level backtick or tilde fences follow the [GFM fence type/length rules](https://github.github.com/gfm/#fenced-code-blocks) and hide their entire contents from suggestion detection. For example, [GitHub's four-backtick example syntax](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-and-highlighting-code-blocks#fenced-code-blocks) displays a triple-backtick block literally; matching its text in a later commit is not acceptance evidence.

The composer can append a validated suggestion block after sanitizing the finding title and prose. Backticks in those fields stay escaped. A synthetic integration test passes a real composer result through `mapAppliedSuggestion` and `scoreFeedbackPrecision`. The caller still needs to verify the published comment, the replacement in its parent diff and the author.

Supply `observedAt` from the first verified observation of the change on the server. Store that instant and reuse it for the same observation after retries and restarts. A missing or malformed time on a matching suggestion raises `FeedbackPayloadError`. The mapper ignores Git's optional `commit.committedAt`, which the committer controls. The caller is responsible for the provenance of `observedAt`. A valid timestamp alone cannot establish it.

This is a conservative subset rather than a complete Markdown parser. Multiple actionable blocks, any unclosed fence, range modifiers, indented/longer/tilde suggestion openers and bare carriage returns yield no suggestion. Outside fenced blocks, raw HTML (`<`), backtick spans, blockquote/list markers and indented-code contexts (four or more leading spaces or a tab on a non-blank line; whitespace-only lines are blank lines) are unsupported and cause the whole comment to yield no suggestion. Callers must not reinterpret that abstention as applied or accepted feedback. Suggestions inside a non-actionable fence remain literal even when their text matches the candidate diff; an ordinary fenced example may coexist with one separate supported actionable block.

A reaction listing is a current observation: a removed reaction is absent from the next result, and the mapper emits no withdrawal signal. A caller may replace a comment's **in-memory observation or replaceable projection** with that result before scoring its active reactions. This does not authorize replacing or deleting persisted feedback: [`feedback_signals`](../db/migrations/0012_publication_schema.sql) rejects UPDATE, DELETE and TRUNCATE. Simply appending each poll to that history leaves withdrawn reactions effective. A future persistence contract must represent withdrawals with append-only events and define how its projection selects active reactions, or maintain a separately replaceable observation projection while retaining the event history. Neither mechanism is implemented here; feeding historical reaction observations directly into precision scoring does not account for withdrawal.

Webhook redeliveries reuse the delivery GUID, so their signals share an idempotency key with a later `occurredAt`; precision scoring counts them once at the earliest time. Thread-resolution and dismissal signals carry webhook _receipt_ time, reactions carry GitHub's `created_at`, and applied suggestions carry the first server observation time. Ordering across sources, and resolve/reopen ordering under delayed, manually redelivered or out-of-order deliveries, is therefore approximate (the earliest-time rule only helps when the first delivery was captured). A trusted event time remains open under #782. Webhook senders and reaction users that GitHub cannot attribute (null, or account types other than User and Bot, such as Mannequin) produce no signal; structurally malformed users fail with `FeedbackPayloadError`, as do signals whose timestamps fail the contract. Other sources must repeat the same event instant for one idempotency key; scoring compares instants, not strings, so `12:00:00Z`, `12:00:00.000Z` and `14:00:00+02:00` are the same time. Empty (deletion-only) suggestion blocks are not detected. Review dismissal maps to `override` for the review's findings, but `override` has `neutral` polarity: it is recorded and never counted as a rejection or acceptance, because a dismissal does not distinguish a false positive from a stale review dismissed after a fix. It stays unscored until that polarity is resolvable. The `confused` reaction is deliberately mapped to `thumbs_down` (a rejection) alongside `-1`; `laugh` and `eyes` are not mapped. This is a scoring choice that evaluation may revisit. In precision scoring a finding's verdict is its latest remaining decisive signal; `reopen` withdraws only the thread-resolution (`resolve`) verdict, so an earlier reaction, applied suggestion or dismissal still counts. The domain contract also accepts finding-linked `dismiss` and `false_positive` signals, but command/API capture is future integration work.

These are pure functions that make no GitHub requests and are tested with synthetic fixture payloads only. They do not subscribe to deliveries, poll reactions, read publications or persist signals. The caller must provide the verified delivery and a trusted `PublishedFindingIndex` scoped to the same installation/repository/run. Persistence must require the finding link and extend the stored signal vocabulary for `suggestion_applied` and `override`; webhook/runtime wiring, reaction withdrawal semantics and evaluation-gate/series integration remain open under #782.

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
not. Writes still queued when a process is killed are lost and were never sent. Durable restart reconciliation and cross-process coordination are
separate work.

## Aggregate check runs

`createCheckRunClient(binding)` requires a trusted App identity, installation and repository binding. The publisher requests `checks: write` for a single repository. For other apps’ annotations, `readAnnotations` requests `checks: read` for that repository and rejects broader credentials. Only identical signing identity, App ID, installation, repository and permission scopes share cached credentials. It does not authorize tenant claims. Every token-mint POST and check POST/PATCH uses one process-shared installation write queue. Writes for an installation serialize and respect spacing and validated integer Retry-After seconds; installations retain independent budgets. GET requests remain unqueued. Credentials are checked at dispatch, and expiry triggers a separately queued mint before the check write. Cancellation or close removes waiting work. A 401 invalidates only the rejected exact-scope credential. HTTP failures and uncertain responses are never automatically retried. Responses are bounded to 1 MiB, redirects are refused, and each dispatched request has a ten-second deadline.

`createAggregateCheckLifecycle` in `@ctr/review` provides queued → in_progress → completed sequencing with the stable literal name `CompleteTech Review` and an HTTPS `/dashboard/runs/<runId>` details URL. This preserves the current publisher contract; issue #392's earlier Multi-Agent Code Review wording is superseded. Identity and prior status are verified before updates. Failed or invalid write responses block further writes until the caller reconciles state. Durable send intent, leases, restart reconciliation, application wiring and authorized dashboard serving remain separate integration work. Loopback HTTP and fake-clock tests use synthetic credentials and do not establish live GitHub acceptance.

### Appending annotations

`appendAnnotations` takes a trusted check ID, the check output and up to 2,000 annotations. It snapshots the caller's fields and validates the snapshots before making any requests, including a 65,535-byte UTF-8 limit on each annotation message. It reads the starting annotation count from the app-owned check and requires the check to be in progress. It sends ordered batches of at most 50 as output on PATCH requests through the installation queue. Each response must report the starting count plus all annotations sent so far. The output must already be bounded; the review lifecycle already truncates summary and text at 65,535 Unicode code points with a visible notice. The caller must sanitize output and annotations before publication.

An instance refuses an append while another append or an update for the same check is queued or in flight, and refuses updates during an append. Ordinary updates can queue together. An update that needs a fresh token can reach GitHub after a later update. A confirmed rejection of the first batch (HTTP 400, 401, 403, 404, 422 or 429) allows the caller to make another write. If a failed batch may have been applied, or an earlier batch succeeded before a later one failed, the client refuses further appends and updates for that check. This guard is process-local and does not provide durable intent, cross-client locking, exactly-once delivery or retry reconciliation. Callers must coordinate all writers and reconcile uncertain outcomes before resuming, including after restart; repeating a successful append creates duplicates. Live GitHub acceptance and integration into the worker remain unverified.
