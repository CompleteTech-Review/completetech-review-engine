# GitHub App private-key and webhook-secret rotation

<!-- ctr-key: CTR-E03-F03-T02 -->

Offline preparation for #280. Actual rotation on both registered dev Apps is
**pending**. The tests below use generated RSA keys and an owned in-memory
protocol authority; they neither contact GitHub nor prove a deployed rollout.
Console changes, secret distribution, process restarts and dev-App requests in
this runbook require a separately authorized operator rehearsal. None were
performed to prepare this document.

## Existing contract and prerequisites

GitHub documents [multiple registered keys for rotation and manual key deletion](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps).
Our [signer](../../packages/github-app/src/app-auth.ts) selects **one explicit
private-key path per App**. Old and new processes can select different registered
keys during a rolling switch. No keyring, automatic fallback or broader token
permission is needed. Review and planner are separate identities; repeat the
procedure for each App, with distinct key material and webhook secrets.

Before an authorized rehearsal, record an owner, a second verifier, the dev App
identity, trusted installation/repository binding, affected process inventory,
change deadline, rollback deadline, and maximum request/job drain duration. Obtain
App administrator and secret-delivery access through the approved operator
process. Do not take an App identity, installation, path or tenant from a PR,
webhook body or other untrusted input. Preserve the
[trusted installation contract](../architecture/installation-lifecycle.md) and
[public client boundary](../../packages/github-app/src/index.ts).

Deliver versioned private-key files through the trusted secret vault and mount
mechanism. This signer reads PEM files; a vault that supports only remote signing
requires a separately reviewed integration. Use an absolute, immutable versioned
path, service-owned regular file, mode `0600`, parent directory `0700`, and
read-only service mount. Keep keys out of repositories, images, shell history,
logs, PRs and diagnostic bundles. File permissions are an operator precondition,
not enforced by the signer. It checks regular-file type, 1–16384 bytes, RSA and a
minimum 2048-bit modulus. Keep clocks synchronized.

| App     | Client identity             | Selected signing file              | Webhook current / previous                                                 |
| ------- | --------------------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| Review  | `CTR_REVIEW_APP_CLIENT_ID`  | `CTR_REVIEW_APP_PRIVATE_KEY_PATH`  | `GITHUB_WEBHOOK_SECRET` / `GITHUB_WEBHOOK_SECRET_PREVIOUS`                 |
| Planner | `CTR_PLANNER_APP_CLIENT_ID` | `CTR_PLANNER_APP_PRIVATE_KEY_PATH` | `GITHUB_PLANNER_WEBHOOK_SECRET` / `GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS` |

The generic `GITHUB_PRIVATE_KEY` and `GITHUB_APP_ID` config fields are not the
selector used by this signer. Configuration-file callers such as installation
reconciliation map their trusted `clientId` and `privateKeyPath` into the same
per-App selector; include these callers in the inventory.

## Planned private-key rotation: operator procedure, not executed

1. Establish the baseline for one dev App using the trusted binding and existing
   narrowly scoped operation. Record success/status, UTC time, application
   revision and safe key-version label; never record JWTs or installation tokens.
2. In that App's GitHub settings, generate a new private key while retaining the
   old registered key. Verify its public fingerprint using GitHub's documented
   procedure. Import it into the approved vault and deliver a new versioned mount
   path. Confirm the identity and fingerprint with the second verifier. Do not
   reuse the other App's key or replace bytes underneath the old path.
3. Start a new dev process using the same client identity and trusted binding,
   selecting the new path explicitly. Use a cold process/cache to perform a
   fresh App authentication and installation-token mint with the existing exact
   repository/permission scope, followed by the intended read operation. Confirm
   the old process can still authenticate during overlap. Warm cached reads alone
   cannot establish that either key signs successfully.
4. While the old key is still valid, rehearse rollback by starting a cold process
   with the old path and proving a fresh scoped mint/read. Switch back to the new
   path and prove it again. Do not widen permissions or retry arbitrary failures
   with the other key. A failure halts the rollout for investigation.
5. Roll the remaining inventoried processes to the new immutable path. Recreate
   long-lived clients: they snapshot their configuration when constructed. Stop
   old processes taking new work, drain in-flight work within the recorded bound,
   and confirm zero active old-path processes/jobs before the retirement deadline.
   Check health and fresh-mint results for every consumer, including command-line
   and scheduled callers. If the finite deadline cannot be met, halt and choose
   an explicit rollback or incident response; do not extend overlap silently.
6. Retire only after new-key fresh authentication and scoped mint/read succeed,
   old work has drained, rollback has been demonstrated, and the verifier has
   checked the inventory. As a conservative local drain policy, allow at least
   10 minutes after the last possible old-key JWT creation plus the recorded
   clock/request allowance. The signer sets `iat=now-60` and `exp=now+540`;
   this policy is not a promise that key deletion preserves issued JWTs.
7. Delete the old registered key in the App settings. Confirm a fresh old-key
   authentication is rejected and a fresh new-key authentication and scoped
   mint/read still succeed. Record sanitized outcome/status and time, then remove
   retired mounts and vault versions according to approved retention/destruction
   policy. Remove temporary downloads and rollback configuration references.
   Repeat independently for the other dev App.

### Cache and rollback limits

The [installation cache](../../packages/github-app/src/token-cache.ts) is
process-local and partitioned by transport. Its scope includes App, client ID,
**path string**, installation, exact repositories and exact permissions (and App
ID when supplied). A different path creates a separate cache scope; changing the
file contents at the same path does not. This is why versioned mounts matter.
The cache stops handing out tokens at least 60 seconds before their recorded
expiry. Closing a client does not purge the shared cache, and creating a new
client in the same process can still reuse it. Restarting the process removes
that process's cache; it does not revoke a credential at GitHub.

The rotation test deliberately models already-issued tokens independently of
key retirement to expose this blind spot. It makes **no assertion about GitHub's
revocation effect on existing installation tokens**. Inventory their latest
expiry and use a cold process/fresh mint for signing evidence. If the rehearsal
also requires proving all pre-switch credentials have expired, wait beyond the
latest recorded expiry plus clock allowance, or use an authorized revocation
procedure and verify the result. Never log credentials to track their expiry.

Before deletion, an explicit switch to the still-valid old path is a rollback.
After deletion, pointing at the old file is not a rollback; use the surviving
valid key or register a replacement through the approved operator procedure.
A `401` fails the request and invalidates the matching cached token; it does not
select another signing key. Resolve identity, scope and configuration errors
before retrying. Do not treat cached success as successful rollback.

## Webhook-secret rotation: operator procedure, not executed

Follow the unchanged [webhook signature contract](../architecture/webhook-signatures.md).
The receiver accepts current and previous secrets per App; this does not claim
GitHub simultaneously configures two sending secrets. Each is at least 16
characters and used byte-for-byte. Generate independent high-entropy secrets
through the approved vault. Never trim values or copy review secrets to planner.

1. Inventory all API receivers and the approved delivery/redelivery mechanism.
   Set a finite overlap deadline covering maximum in-flight delivery time and the
   operator's retry/redelivery window, with a clock allowance. Record how rejected
   deliveries will be identified and reconciled. GitHub failed deliveries are not
   automatically redelivered; the linked signature contract cites that behavior.
   Do not invent a universal GitHub retry duration.
2. Deliver the old value as this App's `*_PREVIOUS` and the new value as its
   current secret. Roll/restart **all** receivers and confirm both signatures are
   verified before changing the sender. A previous-only configuration is invalid.
   An old receiver left behind will reject the new sender.
3. Change this dev App's webhook secret in GitHub settings to the new value.
   Confirm an actual new-secret delivery passes signature verification and reaches
   the intended durable acceptance path. A `503` without a durable adapter only
   demonstrates unavailability, never successful delivery; `202` requires the
   committed inbox/outbox and queue confirmation in the ingress contract.
4. Account for in-flight and failed deliveries during the recorded retry window;
   reconcile/redeliver through the approved operator mechanism. Before its finite
   deadline, confirm every sender/receiver uses the new value and no required
   old-signature delivery remains unresolved. If this cannot be established, halt
   and explicitly decide recovery; observing one new delivery alone is insufficient.
5. Unset this App's previous secret, roll/restart every receiver, verify new
   signatures still pass, and verify old signatures receive `401`. Remove retired
   vault values and temporary copies under the approved retention policy. Repeat
   independently for the other App; its route must remain unaffected.

Rollback while both secrets are trusted: keep both accepted on every receiver,
restore the sender to the old value, confirm delivery, then make old current and
remove the abandoned new value after its own in-flight/retry drain. If previous
has already been removed, restore dual receiver acceptance everywhere before a
sender rollback. Never remove signature verification to recover delivery.

## Compromise response

A suspected compromised key/secret is not an ordinary rollback candidate. Stop
using it and invoke the incident owner; containment may require refusing work
instead of preserving availability. Replace and revoke the affected App key,
remove compromised webhook secrets from **both** receiver slots, and coordinate
the sender switch without a prolonged compromised-secret overlap. Review issued
tokens separately and use authorized revocation/installation controls as needed;
local cache cleanup alone is not containment. GitHub's
[credential incident guidance](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app)
describes replacing exposed credentials and revoking compromised tokens. Preserve
sanitized incident evidence and required delivery records. Never roll back to a
known compromised value or enable cross-App fallback.

## Exact offline verification

From the repository root with Node 24 and pnpm 10, with the frozen dependency
store already populated (an empty offline store fails; do not enable network as
part of this check):

```sh
pnpm install --offline --frozen-lockfile
pnpm exec turbo run build --filter='@ctr/github-app^...' --filter='@ctr/api^...' --concurrency=2
pnpm --filter @ctr/github-app exec vitest run test/rotation.test.ts
pnpm --filter @ctr/github-app exec vitest run test/client.test.ts test/modulus.test.ts test/installation-client.test.ts test/token-cache.test.ts
pnpm --filter @ctr/config exec vitest run test/webhook-secrets.test.ts
pnpm --filter @ctr/api exec vitest run test/webhook-signature.test.ts test/webhook-signature-ingress.test.ts test/logger-redaction.test.ts
pnpm --filter @ctr/github-app lint
pnpm --filter @ctr/github-app typecheck
pnpm exec prettier --check packages/github-app/test/rotation.test.ts docs/operations/github-app-rotation.md
python3 scripts/ctr_plan.py validate
git diff --check
```

The new suite generates four ephemeral RSA keys in a private temporary directory,
uses the production signer and installation client, verifies their actual
signatures with `node:crypto`, and cleans up the files. It proves old/new overlap,
explicit cutover, fresh rollback before retirement, rejection after retirement,
configuration snapshots, cache masking and expiry, App isolation, exact narrow
mint scope and no fallback. Its injected authority makes no network calls.
Existing webhook/config suites exercise both secrets, removal, isolation,
byte-exact verification, redaction and failure behavior unchanged. These are
synthetic cryptographic/protocol and route checks, not a dev-App rehearsal.

## Evidence needed to complete #280

Keep both original acceptance criteria open until the authorized operator records
actual dev-App evidence: two registered keys overlap, both receiver secrets work
during sender transition, fresh scoped mint/read succeeds before and after
cutover, rollback works before retirement, retired keys/secrets fail, each App
remains isolated, and delivery drain/reconciliation completes. Record UTC times,
revision, safe version labels, sanitized outcomes and reviewer sign-off. Attach no
private material, token, signature or payload. The missing external unblock is
an authorized administrator performing and recording this procedure on **both**
registered dev Apps; offline tests cannot replace that acceptance evidence.
