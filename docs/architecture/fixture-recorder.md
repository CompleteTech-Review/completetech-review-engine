# Redacted response recording and replay

Refs #324 (`CTR-E06-F03-T03`), CTR-REQ-012 and CTR-REQ-047.

`FixtureRecorder` captures the result of one explicit injected provider invocation
and publishes a bounded fixture file. Reloading supplies the existing
`MockProviderAdapter` through `definePromptFixtures`. It never invokes an adapter
from construction or replay. Tests exercise synthetic adapters only; no live
vendor recording, provider availability, legal permission or production execution
has been demonstrated.

## Privacy contract

The private request exists only in memory. The filename is the existing
`ctr-prompt-fixture/v1` request digest. Files contain only the format, digest,
redaction-policy digest, structured-mode flag, sanitized text, finish reason and
validated token counts. There are no raw prompts, model/provider identifiers,
headers, timestamps, credentials, raw output copies or exception diagnostics.
An unsalted request hash can reveal equality and permit guessing low-entropy
prompts; it is not anonymization. Keep even these minimized fixtures private.

Plain text becomes the constant `[redacted]`. Structured output is first parsed
with a separately owned copy of the declared schema, which removes unknown object
properties under the existing provider contract. Every string becomes
`[redacted]`, every number becomes zero, and every boolean becomes false; null
remains null. Arrays and declared object structure remain, including cardinality
and optional-field presence. Property names must be bounded ASCII identifiers.
These structural facts, usage and finish reason are deliberately retained metadata.
Do not use this recorder when even that metadata is sensitive.

An explicit `publicStrings` list may retain up to 64 bounded public protocol tokens,
such as `high`, `model`, `file` and an illustrative public rule identifier.
This list and schema property names are trusted source-owned policy. Never derive
them from a request, private model output, tenant configuration or credentials.
The recorder copies this policy and pins its digest; another policy cannot load
the same file. Schema validation establishes shape, not privacy. Declaring a
private token public is a caller policy error that schema checks cannot detect.
The default is conservative and preserves no arbitrary response string.

The transformed JSON is serialized and validated against the retained schema
again. Unsupported schemas, invalid original JSON, unsafe property names, bounded
resource overflow or schema-incompatible redaction fail before persistence.
For example, `z.literal('ok')` requires the static public token `ok`; a numeric
literal other than zero cannot survive this redaction profile. No original value
is retained to make validation pass. This is deterministic replay of sanitized
content; it does not reproduce private content or necessarily preserve downstream
finding locations and semantic checks. Finding-shaped tests preserve public
severity/source labels while replacing private paths, titles and bodies.

## Explicit use and trust boundaries

Create an owned `0700` directory, then construct
`new FixtureRecorder({ directory, publicStrings: ['ok'] })`. Call
`record(alreadyAuthorizedAdapter, request, signal)` to capture and
`replay(request)` to reload a fresh mock adapter. The original request is supplied
in memory on reload; the store never needs a plaintext request index. An unknown
request fails rather than falling back to an adapter. Existing fixtures reject
duplicate recording before another invocation. Concurrent recorder instances may
both invoke before one wins publication; this is not once-only paid dispatch.
The directory is trusted operator configuration, isolated per tenant/trust domain;
both capture and replay require the caller's authorization. A prompt hash supplies
no tenant identity or access grant. Do not expose arbitrary directory selection.

Trusted composition must enforce tenant/actor, terms, credential, permitted
endpoint and budget admission on the injected adapter before each actual network
operation. This helper supplies none of those permissions. It reads no ambient
credentials and contains no provider transport. Calling it with a synthetic
adapter proves capture behavior only. There is no automatic recorder in the review
gateway or operator CLI, and no recording is enabled by default.
Capture uses `invoke`; replayed stream chunks are synthesized by the existing mock
adapter, rather than a recording of the vendor's original stream boundaries.

## Persistence and failure behavior

The POSIX directory and files must belong to the current UID, with exact
`0700`/`0600` permissions; unsupported ownership semantics fail closed.
The supplied path's ancestors and other processes with this UID are
trusted. The implementation rejects final-component symlinks and nonregular files;
it is not an adversarial same-UID filesystem sandbox. Recorded envelopes and input
responses are at most 256 KiB; requests have at most 128 messages and one million
serialized message bytes. Structured transformation is limited to 32 levels and
4,000 nodes. Reads are bounded, reject noncanonical envelopes and validate the
policy and redacted scalar vocabulary again.

Publication normalizes the exclusively opened descriptor to `0600` independently
of the process umask and verifies its owner, type, mode, link count and exact size
before linking it. It writes only sanitized bytes to that temporary file, syncs it,
atomically links it without replacing a prior fixture, removes the temporary link,
then syncs the directory. Success follows those syncs. A crash or filesystem error
can leave a sanitized temporary file or an already published fixture with an
uncertain acknowledgement; retry must inspect/replay rather than overwrite it.
Readers during publication may conservatively reject the transient extra link.

An explicit cancellation/deadline bounds the caller's wait (default five seconds,
configurable 100 ms–30 seconds). One recording slot remains held until underlying
work settles, even after timeout. Adapters must honor the signal; a cancelled wait
does not prove a remote call stopped. Cancellation is checked before publication;
a cancellation racing an in-progress filesystem publication can leave a retained
fixture. Diagnostics contain fixed classifications and never attach raw causes.

Rollback removes the unused source integration. Preserve existing captured
fixtures according to their access and retention policy; do not delete retained
data as part of rollback. Required CI, reviews and integration gates still apply.
