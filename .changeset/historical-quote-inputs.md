---
'@ctr/db': minor
---

Extend `review_unit_quotes` in migration 0074 with nullable `additions`, `deletions`, and `preset_depth_factor` columns, all-or-none and safe-integer range checks, exact `v1` unit agreement validation, and a rollback that refuses to discard retained inputs.
