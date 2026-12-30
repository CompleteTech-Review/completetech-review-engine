# Derived context readback

The internal derived context readback reader verifies a previously recorded derived snapshot on replay without writing to the database. It accepts an authorized tenant ID, run ID, head SHA, snapshot ID, expected parent ID, and caller-retained encoded bytes, and returns only validated identity and SHA-256 digest metadata. It is not exported as a public package API and performs no schema changes, plaintext storage, or live worker wiring.

## Verification and byte custody

The caller owns authorization, encoding, durable encrypted storage, and retention of the derived context bytes. Before entering the transaction, the reader snapshots the mutable caller buffer and hashes the exact bounded bytes (1 byte to 4 MiB) with SHA-256. Inside a tenant transaction, it executes a single read-only `SELECT` against `context_snapshots` joined to `review_runs`, `pull_requests`, and `commit_snapshots`, applying the same immutable capture and run identity checks as [derived-context-lineage.md](derived-context-lineage.md), including matching `capture_document.pullNumber` when present. It compares the recorded `parent_id` and `content_hash` against the expected parent and computed digest, and re-checks every returned identity field in code. It never inserts a missing snapshot on read.

## Failure behavior

All invalid inputs, missing rows, mismatched tenant, run, head, parent, or digest values, aborted signals, and database failures throw the same generic error (`Derived context readback unavailable`). Error messages omit encoded bytes, digests, and tenant or snapshot identifiers so callers cannot distinguish why a verification failed.
