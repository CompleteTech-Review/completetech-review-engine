# Structured planner scope storage

Migration 0059 attaches a structured scope to an existing `planner_drafts` version and its session's interview. Existing manual previews are unchanged and do not acquire a structured scope automatically. A structured revision requires a new immutable preview version.

Before publishing, a trusted caller must assemble all children, insert a `seal` row in `planner_scope_posts`, and commit that transaction. The seal serializes with child inserts and compares the exact immutable `document_json` bytes to PostgreSQL's `jsonb::text` representation of the complete scope projection below. The existing preview constraint also binds those bytes to its SHA-256 content hash. A mismatch fails closed. After the seal commits, no children can be added or changed; the caller may publish those exact bytes and insert a separate `post` row with its comment ID. A post requires a committed seal. The post is a caller attestation, not proof of a remote GitHub comment, and grants no authority to write GitHub objects.

The preview is the PostgreSQL `jsonb::text` representation of this object, with each array sorted by its `key` in PostgreSQL `C` collation (empty arrays are `[]`):

```json
{
  "interview_id": "UUID",
  "summary": "...",
  "requirements": [{ "key": "R1", "description": "...", "source": "...", "status": "decided" }],
  "recommendations": [{ "key": "REC1", "specialist_id": "...", "body": "..." }],
  "verifier_checks": [{ "key": "V1", "verifier": "...", "result": "..." }]
}
```

Use `SELECT $1::jsonb::text` to produce the canonical preview bytes, then hash the exact returned UTF-8 string. The retained interview ID binds the projection to the scope's session. Requirements have decided, proposed or assumption status. Vendor independence and approval are outside this schema; planner writes still require live authorization and approval of the exact draft version. The seal validator requires read access to the preview, scope, all three child tables and posts. The scope and each child have forced tenant RLS and composite foreign keys. Mutations require read committed isolation.

Rollback requires the owning migration login, disabled writers, a transaction, and no retained structured scope records.
