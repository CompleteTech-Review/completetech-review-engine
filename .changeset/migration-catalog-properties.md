---
'@ctr/db': patch
---

Expand disposable migration catalog coverage, validate history metadata and migration inventory, enforce a reviewed PostgreSQL 16 baseline in CI, and isolate migration fixtures in supervised disposable PostgreSQL clusters. Guard fixture transaction boundaries and global objects, reset operation sessions, and supervise cluster teardown. Enforce atomic fixture SQL on the server and isolate harness catalog and history resolution. Verify inverse history deletion and retain deterministic encoding between inverse files. Verify supervised teardown after its process exit.
