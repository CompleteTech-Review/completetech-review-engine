# Per-agent check confirmation integrity

Per-agent check creation copies the validated fields from each writer response into
an owned record before retaining it. The retained check and agent attribution are
frozen, and reads of `created` return frozen snapshots. A numeric check ID can be
confirmed for only one agent during a creation attempt. If a later response reuses
an ID already confirmed for an earlier agent, creation stops with the later agent
still marked uncertain; earlier confirmations remain available.

Offline tests cover a writer that reuses one mutable response object, a repeated ID
with otherwise request-matching metadata, attempted mutation through the created
getter, a clean multi-agent run, and skipped-agent behavior. Disabled behavior
remains covered by the existing per-agent creation tests. These tests exercise the
local writer seam only. They do not establish live GitHub behavior or perform
reconciliation; callers still own reconciliation of uncertain creates before retry.
