# Shared PR context v1 (bounded pure builder)

`buildSharedPrContext` is a pure internal encoder for separately trusted, already
admitted capture and preauthorized auxiliary material. It checks supplied identity,
canonical capture bytes and hashes, but cannot authenticate an arbitrary caller,
authorize source access or verify an auxiliary source digest against unavailable
source bytes. The builder itself does not fetch context, start a worker, call a provider or persist an artifact. The caller must establish the trusted bindings.

The returned immutable string includes the `ctr-shared-pr-context-v1` domain line;
its exact UTF-8 bytes define its SHA-256 and byte budget. Output overflow rejects
without truncation or partial success. The captured diff is preserved verbatim and
captured file content is labelled head-only or unavailable. No base content, symbol
truth, evidence level or permission is inferred. Fixed encoding and field limits are
engineering choices subject to review, not original-spec or live policy acceptance.
Original 340/279, full 343/789, human/security/legal/privacy/live holds remain.

A section may instead have status `unknown`, with only its run binding and no
items or source provenance. The symbols section may have status `partial` with
source metadata and observations. Neither status asserts complete coverage; a
complete section with an empty items array remains distinct.
