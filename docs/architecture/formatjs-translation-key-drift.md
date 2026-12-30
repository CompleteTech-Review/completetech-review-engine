# FormatJS translation source revision drift

`compareFormatJsTranslationKeyDrift` compares normalized FormatJS catalogs offline.
The caller supplies the current source catalog and each locale’s translated messages,
including the SHA-256 digest of the default message that was current when each
translation was recorded. The helper hashes each current default message and reports
`stale-translation` only when a matching translation has a complete recorded digest
that differs. A translation whose text did not change is current when its recorded
digest was refreshed; text equality is never evidence of freshness or staleness.

## Input and diagnostics

The source catalog has a locale and messages with `id`, `defaultMessage`, and source
`location`. Each translation catalog has a locale and messages with `id`, translated
`message`, target `location`, and optional `sourceDigest`. Digests are lowercase
64-character SHA-256 hex strings over the exact UTF-8 default message. A caller may
mark `sourceDigestStatus: 'incomplete'` when provenance exists but cannot establish a
complete source revision. An omitted digest reports `missing-source-digest`; an
explicitly incomplete record reports `incomplete-source-digest`.

Only IDs present exactly once in both the source and locale catalog are compared.
Duplicate IDs on either side report `ambiguous-message-id` for that locale and are
never used to guess a revision. Source IDs without a translation (including newly
added keys) produce no drift diagnostic. Results are sorted by locale, ID, and code.
Diagnostics include identifiers, digests, and source locations, but never source or
translated message text. Treat those identifiers and locations as potentially
sensitive metadata.

## Bounds and scope

Inputs must be plain objects and dense arrays. Per-catalog message count is capped at
5,000; there are at most 256 locale catalogs; IDs and file paths are capped at 1,024
characters; locale labels at 128; message text at 100,000; aggregate input characters
at 1,000,000; and diagnostics at 20,000. Malformed digests and invalid input throw;
exceeding a bound throws `resource limit`. The helper performs no extraction, source
control access, translation, or language quality judgment. It is an internal module
and is not re-exported from the evidence package entry point.
