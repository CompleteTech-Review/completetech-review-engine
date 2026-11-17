# Privileged PR snapshot capture

This source slice implements a reusable GitHub.com capture client and a concrete
operator command. It advances #279 (`CTR-E03-F03-T01`) and #340
(`CTR-E07-F01-T01`), requirements CTR-REQ-001 and CTR-REQ-018. It does not complete
either issue: App registration, deployed grants, trusted tenant admission,
CommitSnapshot database persistence and immutability, and the
review workflow remain separate acceptance work. Original source specifications
remain unavailable; the limits below are explicit engineering decisions.

Build and capture using a **trusted operator-selected** binding:

```sh
pnpm --filter @ctr/github-app build
mkdir -m 700 /absolute/private/snapshots
node packages/github-app/dist/snapshot-cli.js review 123 456 example repository 7 0123456789012345678901234567890123456789 /absolute/private/snapshots
```

Configure the selected App with `CTR_REVIEW_APP_CLIENT_ID` and
`CTR_REVIEW_APP_PRIVATE_KEY_PATH`, or the corresponding `CTR_PLANNER_APP_*`
variables. Key handling follows [the existing delivery client](README.md).
There is no cross-App fallback or use of ambient `GH_TOKEN`/`GITHUB_TOKEN`. Run only
with an authorized, registered App and existing installation grants. Synthetic
tests generate their own keys and replace transport; they do not demonstrate live
registration, GitHub grants or production acceptance.

The output directory must already exist, be absolute, be owned by the process
user, and have no group/other permissions. The operator must control the directory
and its ancestors for the whole operation. The Unix filesystem must support hard
links and directory synchronization. A fully written and synchronized private
temporary file is linked atomically as `<contentHash>.json`; an existing name is
an error and is never overwritten. The temporary name is removed on normal
completion/error. Abrupt process or machine loss may leave a hidden temporary
file. This is local publication, not PostgreSQL or cloud durability, and the
operator can still change or delete files afterward. A publication error after
the final link may leave the complete artifact present; inspect the digest name
before retrying. Cancellation checked before publication prevents that link;
cancellation after the atomic link cannot undo publication.

The command prints only the artifact path and digest. Artifact contents include
untrusted repository data and may include secrets present in that repository;
keep artifacts private and do not log their contents. Errors omit HTTP bodies,
credentials and filesystem diagnostics. Local output paths are operator data.

## Reusable caller contract

```ts
import { createSnapshotClient } from '@ctr/github-app';

const client = createSnapshotClient({
  app: 'review',
  installationId: 123,
  repositoryId: 456,
  owner: 'example',
  repo: 'repository',
});
try {
  const snapshot = await client.capture({
    pullNumber: 7,
    expectedHeadSha: '0123456789012345678901234567890123456789',
  });
  // Pass the bounded immutable value into the caller's checked persistence step.
} finally {
  client.close();
}
```

Creating this client is a privileged server/operator capability. Its binding
must come from a trusted installation/repository mapping under the caller's
tenant authorization, with current installation state rechecked before review
admission and before committing a snapshot. A signed webhook's asserted IDs alone
are not such a mapping. The client cannot establish tenant authorization or
prevent suspension between capture and a later caller action. No production
worker, ingress or dashboard caller is claimed here. In particular, lifecycle
handling for suspended installations remains part of #281.

Each client has one fixed App/installation/repository scope and one concurrent
capture. Tokens stay inside the client. The mint request names exactly one
repository ID and fixed `contents: read` and `pull_requests: read` permissions;
the latter reads PR metadata and the former reads the pinned comparison. GitHub
also grants its required read-only metadata permission. A returned scope that
contradicts these permissions or an included repository list is rejected. The
client snapshots credential configuration at construction. Tokens live in one
process-local installation cache shared by every call path (snapshot, base-config,
admission metadata, planner comments and lifecycle reconciliation). An entry is
keyed by App, signing client ID and key path, installation, verified App ID where
the path checks one, the exact repository set and the exact permission set, so
paths share a token only when they would mint an identical least-privilege token.
A token is served only until expiry minus 60 seconds (lifecycle also requires it
to outlive its 30-second capture deadline). A 401 drops that credential for every
holder, and a lifecycle observation of a suspended or deleted installation drops
all of its scopes. `close()` ends the client but leaves a shared entry to expire;
the cache holds at most 256 scopes and is never exported. Injected test
transports get isolated partitions. It does
not retry failed requests or automatically replay token creation. A subsequent
explicit capture can mint again. Closing cancels active requests and rejects
future captures; it does not remotely revoke a token already issued. Recreate a
client to change its App configuration; key rotation and remote revocation are
separate operational concerns.

Installation tokens are opaque credentials, including GitHub's current stateless
format. The client accepts 1–4096 visible ASCII characters and rejects whitespace,
controls and non-ASCII values before constructing an HTTP header. It does not
decode or validate a GitHub token's internal claims or signature. See GitHub's
[completed stateless-token rollout](https://github.blog/changelog/2026-10-02-stateless-github-app-installation-tokens-rolled-out/).

## Capture identity and bounds

The first PR read checks the expected head, repository ID and file count. Both
comparison metadata and diff are fetched using the captured **base/head commit
SHAs**, rather than mutable PR file pages. A final PR read requires the same
repository, head, base and file count. This detects observed staleness; it cannot
guarantee the PR stays unchanged after the final check. Pinned comparison content
remains tied to those commit SHAs even if mutable PR state changes and returns
during acquisition. Record the base-branch SHA and merge-base SHA distinctly.

The supported profile is at most 300 changed files, a maximum 2 MiB per HTTP body,
a 10-second request deadline and a 30-second capture deadline. Larger captures or
inconsistent file counts fail rather than being reported complete. The comparison
API supplies files on its first page; additional commit pages are unnecessary
because this snapshot does not enumerate commits. Response URLs and pagination
links are never fetched. Redirects are rejected. No code is executed or fetched
from file-provided URLs. Changed non-removed files are fetched through immutable
Git blob SHAs. Each decoded text blob is limited to 512 KiB and aggregate decoded
text to 4 MiB; blob-response JSON also obeys the 2 MiB body ceiling. Blobs are
validated for SHA, declared size, canonical base64 and strict UTF-8 without NUL.
Binary or oversized files fail this supported text-only capture profile. Removed
files have explicit null content because they have no head file to scan. Local private-key reads on stalled filesystems are not
interruptible by the HTTP deadline.

Files contain bounded metadata and full text for each non-removed changed blob.
The separate diff is the GitHub comparison representation. Consumers must exclude
removed files from head scanning and must not substitute this text-only profile
for binary evidence. Snapshot values are
deep-frozen. `contentHash` is lowercase SHA-256 over UTF-8
`JSON.stringify(content)`, excluding `contentHash`, with the versioned field order
`schemaVersion, app, installationId, repositoryId, owner, repo, pullNumber,
headSha, baseSha, mergeBaseSha, files, diff`; file fields use `filename, status,
sha, previousFilename` when present, then `additions, deletions, changes, content`. Files
are sorted by filename using JavaScript code-unit order. Capture time is excluded.
The hash proves content identity, not GitHub authenticity or tenant authority.

Existing database snapshots have a head-only natural key and no enforced content
hash/immutability contract. A future persistence slice must choose an explicit
first-capture/conflict policy for base changes, enforce immutable content, and
return success only after a checked tenant transaction commits. This command does
not write that table or mark a review complete.

Primary GitHub contracts: [installation token creation](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app),
[PR metadata](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request), and
[commit comparisons](https://docs.github.com/en/rest/commits/commits#compare-two-commits).
Rollback removes the new API/command and configuration; it cannot revoke issued
tokens or remove previously published artifacts.

Reproduce the synthetic production-only command and public-import proof using a
new empty deployment destination after building:

```sh
pnpm --filter @ctr/github-app deploy --prod --legacy /absolute/new/snapshot-proof
node packages/github-app/test/snapshot-production-proof.mjs /absolute/new/snapshot-proof
```

The proof independently verifies generated JWT signatures, fixed scope, protocol
ordering, decoded full text, content digests and private artifact publication for
both Apps. It uses only Node built-ins and a replaced transport, with no GitHub
request. The regular package test suite additionally exercises size ceilings,
stale identities, token expiry, cancellation, malformed responses and artifact
collisions. Unified diff validation requires complete supported hunks and file
sections whose addition/deletion totals match the comparison metadata; malformed,
truncated or binary diff representations fail the text-only profile.

The loopback HTTP suite additionally runs native `fetch` against a disposable
local server through the internal test transport seam. It verifies streamed body
limits, redirect rejection, stale final metadata, error privacy and a complete
scoped capture with token reuse. This proves local HTTP behavior with generated
keys and synthetic responses; it does not contact GitHub or establish live App
permissions, tenant authorization or production TLS behavior.
