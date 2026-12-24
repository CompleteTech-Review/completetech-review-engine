# Encrypted evidence operator runtime

> Test-owned PostgreSQL role and service checks have passed; they do not establish live provisioning authority or installation outside the fixture. Product identity and live authorization, audit integration, trusted execution provenance, key rotation and physical retention remain open requirements.

This is a bounded replacement engineering contract for parts of #371, #315,
#316 and #778 (`CTR-E08-F05-T01`, `CTR-REQ-018`, `CTR-REQ-025`,
`CTR-REQ-049`). The original cited specification is unavailable. It follows
[AWS hosting ADR 0008](../adr/0008-hosting-platform-and-iac.md) and
[enforced sessions ADR 0010](../adr/0010-enforced-tenant-database-sessions.md).
It does not establish production provisioning, product caller identity, tool
execution, key rewrapping/rotation, physical retention erasure, or AWS durability.
Those parent acceptance criteria remain open.

## Authority and supported input

The operator config is a trusted authorization profile for exactly one tenant,
review run, head and artifact UUID. A product caller must verify its own identity,
tenant grants, run/head binding and tool execution provenance before calling the
reusable runtime. SARIF contents, a selected tenant slug, a filename, and a claimed
tool name do not establish authority. The operator profile explicitly attests the
tool identity/version/tier; normalization alone does not prove execution.

The SARIF path accepts version 2.1.0 with 1–10 runs and at most 2,000 total results. Its input
is UTF-8, at most 4 MiB and structural depth 24. The runtime checks the byte limit
before copying caller-owned input. Each run must match the trusted
tool name and version. Results require a rule ID, literal `message.text`, explicit
`level`, one primary physical location with a relative repository URI, and positive
ordered start/end lines. `endLine` defaults to `startLine`. Levels map `error` to
`high`, `warning` to `medium`, `note` to `low`, and `none` to `info`. The normalized
record carries format, source, tier and tool provenance; its evidence level is
`static_tool` only under the trusted caller's execution attestation.

Absolute/remote/traversing paths, URI base/index indirection, suppressed results,
non-fail result kinds and alternate message representations are rejected. This
subset does not silently resolve default rule severity, external locations or
artifact indices. These restrictions describe SARIF, not the other supported formats.

The explicit non-SARIF paths support JUnit XML, LCOV and Cobertura coverage,
and ESLint and Vitest JSON. They use the caller-supplied changed lines and, for
JSON, the caller's explicit origin. Their bounds and schemas are implemented by
the respective normalizers; selection does not attest execution.

## Stored identity and completion

Migration 0039 defines operator metadata only. SQL can enforce the pending-to-ready
transition and immutable binding; it cannot prove an external object was read back.
The trusted operator/runtime must perform that verification before finalizing. The
operator supplies binding and attestation; neither SQL nor mock receipts establish
actual external tool execution. The disposable down migration must run as the table
owner in a single transaction and refuses any retained pending or ready metadata,
including expired rows from any tenant. Object bytes require separate retention.
Owned PostgreSQL role and rollback tests run in the test fixture; this does not
assert that migration 0039 has been installed in a live environment.

The normalized document includes the digest of the original report bytes. Its
canonical JSON plaintext digest, length and expiry are immutable metadata.
`evidence_artifacts` binds the artifact UUID to the actual tenant/run/head foreign
key under forced row security. The checked tenant database factory rejects
privileged credentials; deployment grants must be administrator-owned, with
`SELECT, INSERT, UPDATE` on this table and the required schema access, without
ownership, role membership, bypass, schema creation or global security access.

The upload protocol is:

1. Commit an immutable `pending` reservation before contacting object storage.
2. Encrypt with a fresh AES-256-GCM data key and 96-bit random nonce. KMS wraps
   the key using the full tenant/run/head/artifact/plaintext-digest/expiry context.
   The exact context keys are `purpose` (`ctr-evidence-v1`), `tenantId`,
   `reviewRunId`, `headSha`, `artifactId`, `plaintextDigest` and `expiresAt`.
   The same context authenticates the ciphertext. Signing material and database
   connection values are read through Secrets Manager references, never operator
   config secret values.
3. Create `tenants/<tenant>/runs/<run>/<head>/<artifact>.json` using S3
   `If-None-Match: *`. Existing objects are never overwritten.
4. Read the actual stored envelope, verify its context, authenticated decryption,
   plaintext digest and length, then commit the ciphertext digest and `ready` state.

Concurrent/repeated identical uploads converge. A different source, binding, size
or expiry for the same identity conflicts. An uncertain send, cancellation,
verification failure or failed metadata commit cannot report ready. A retry
inspects the deterministic existing object rather than blindly overwriting it.
Its pending receipt makes uncertain objects discoverable; the `status` command
reports pending/ready/expired without returning source or key material. Cancellation
after the final commit can leave verified metadata ready while the caller reports
cancellation; status or an identical retry resolves that uncertainty without
creating another object. Objects
whose existing envelope fails verification stay unavailable and require operator
investigation and a new artifact identity; automatic replacement is forbidden.

Metadata and ciphertext are retained on failure. Expiry is an access deadline,
not an assertion of physical erasure. Production deployment still needs an
audited object lifecycle/retention process, key policies and tenant-bound IAM;
this source does not delete or rewrap stored evidence.

## Commands and signed downloads

Build dependencies with the repository-pinned Node/pnpm:

```bash
pnpm exec turbo run build --filter=@ctr/evidence
pnpm --filter @ctr/evidence evidence ingest /trusted/profile.json result.sarif
pnpm --filter @ctr/evidence evidence status /trusted/profile.json
pnpm --filter @ctr/evidence evidence issue /trusted/profile.json private.cap
pnpm --filter @ctr/evidence evidence serve /trusted/profile.json
# Or redeem locally without an HTTP client; writes private.cap.json exclusively.
pnpm --filter @ctr/evidence evidence download /trusted/profile.json private.cap
```

For non-SARIF reports, explicitly select the parser and provide a trusted JSON
file containing the head-side changed lines (repository-relative paths and inclusive
ranges). Supported formats are `junit`, `lcov`, `cobertura-xml`, `eslint-json`,
and `vitest-json`. JSON formats additionally require the trusted operator to state
`caller_claimed`, `model_inferred`, or `executed`; use `executed` only when execution
is independently established. The report does not select its own evidence origin.
For example, with a `changes.json` containing
`[{"path":"src/example.ts","lines":[{"start":7,"end":7}]}]`:

```bash
pnpm --filter @ctr/evidence evidence ingest /trusted/profile.json report.xml junit changes.json
pnpm --filter @ctr/evidence evidence ingest /trusted/profile.json coverage.lcov lcov changes.json
pnpm --filter @ctr/evidence evidence ingest /trusted/profile.json report.json eslint-json changes.json caller_claimed
```

The config has the following reference-only shape. Replace the illustrative ARNs,
IDs and expiry with provisioned references and an existing authorized run/head;
these values do not provision anything:

```json
{
  "aws": {
    "region": "us-east-1",
    "bucket": "ctr-evidence-reference",
    "keyId": "arn:aws:kms:us-east-1:000000000000:key/00000000-0000-4000-8000-000000000000"
  },
  "databaseSecretId": "arn:aws:secretsmanager:us-east-1:000000000000:secret:ctr/evidence/database",
  "capabilityKeySecretId": "arn:aws:secretsmanager:us-east-1:000000000000:secret:ctr/evidence/capability",
  "databaseSchema": "public",
  "downloadOrigin": "http://127.0.0.1:8787",
  "binding": {
    "tenantId": "00000000-0000-4000-8000-000000000001",
    "reviewRunId": "00000000-0000-4000-8000-000000000002",
    "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "artifactId": "00000000-0000-4000-8000-000000000003"
  },
  "expiresAt": "2030-01-01T00:00:00.000Z",
  "provenance": { "toolName": "trusted-tool", "toolVersion": "1.0", "tier": 0 }
}
```

Set expiry to a canonical UTC ISO timestamp within the next 30 days. Keep the same
profile for replay; changing expiry changes immutable identity. The database
secret contains JSON with `connectionString`; the capability secret is canonical
base64 for a 32-byte random key. Neither belongs in the config. AWS adapters use
the SDK workload-identity credential chain. An explicit `aws.localEndpoint` permits
only HTTP on `127.0.0.1` with a port and uses documented local `test` credentials;
it is a local reference topology and provides no production credential evidence.

`issue` creates a private file exclusively, containing a URL signed for the
tenant/run/head/artifact/ciphertext digest with a lifetime no longer than 60
seconds or the artifact expiry. The HTTP server binds only IPv4 loopback, fixes
the authorized binding from its trusted profile and never trusts `Host` or a URL
tenant selector. Downloads recheck metadata, expiry, ciphertext and authenticated
decryption. HTTP responses use no-store and no-referrer headers; there are no URL,
body or key logs. URLs are bearer capabilities, so do not publish them in logs.
Production HTTPS/authenticated routing is separate caller integration; the
loopback server is an operator path. HTTP plaintext downloads require this signed
URL, while the privileged local redemption command performs the same capability
checks. Output files are private and created atomically without replacing existing
paths. Commands print only artifact ID and completion status; errors use fixed
categories.

## Verification and operational limits

Normal unit tests explicitly skip the service suite. For a real local contract,
provide PostgreSQL16 fixture binaries and an owned LocalStack4.2 endpoint offering
S3, KMS and Secrets Manager:

```bash
CTR_TEST_PG_BINDIR=/path/to/postgresql16/bin \
EVIDENCE_SERVICE_TESTS_REQUIRED=1 \
EVIDENCE_LOCALSTACK_ENDPOINT=http://127.0.0.1:4566 \
pnpm --filter @ctr/evidence exec vitest run test/service-roundtrip.test.ts --maxWorkers=1
```

Required mode fails if the endpoint is missing, and the service suite accepts only
an explicit IPv4 loopback HTTP endpoint. The Turbo test configuration declares the
three inputs for strict-mode forwarding and cache keys, but `pnpm test:turbo-env`
does not test the evidence-specific inputs or missing-endpoint failure. The
`Evidence operator contract` workflow runs the metadata and service suites directly
in required mode and checks their JSON results for the exact passing counts and no
pending or failed tests. The local command above does not apply those JSON guards.
The database fixture and loopback HTTP/proxy processes are owned by the test;
only uniquely named local test buckets/keys/secrets may be removed. A fault proxy
can drop the response after a real accepted S3 PUT to exercise uncertainty.
The signed service-test changes and exact successful hosted jobs are recorded for
[Cobertura and Vitest](https://github.com/CompleteTech-Review/completetech-review-engine/commit/7fb794110932e23eb2d07254debca397cf7c4a77)
([job](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/49387900934/job/152003842251)),
[JUnit](https://github.com/CompleteTech-Review/completetech-review-engine/commit/46cbf66692d9af283813df8c32949b0c6204bd6f)
([job](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/49405914433/job/152067936572)),
and [LCOV and ESLint JSON](https://github.com/CompleteTech-Review/completetech-review-engine/commit/4426980d663a827e7b24484ade277fafcb05a872)
([job](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/49409374589/job/152080156213)).
The last job also includes the SARIF control and enforces twelve service cases with
no failures or skips. These are test-owned PostgreSQL and loopback LocalStack
results, not proof of live AWS operation or production acceptance.

Actual test results and skips belong in the PR evidence, not assumptions from this
runbook. LocalStack semantics do not demonstrate AWS IAM/KMS isolation, retention
erasure, or persistence across host restart.

Rollback disables the new command/caller and preserves encrypted artifacts and
immutable metadata for investigation. Do not drop artifacts or disable tenant
policies as a rollback. Schema-down files are disposable-test inverses only.

Primary API references: [S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)
and [KMS encryption context](https://docs.aws.amazon.com/kms/latest/developerguide/encrypt_context.html).
