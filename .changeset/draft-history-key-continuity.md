---
'@ctr/planner': patch
---

Validate retained requirement identity maps against all historical sealed drafts in `reviseDraftFromAnswer` before allocating new requirement keys or returning an exact replay, preserving legitimate retired entries and preventing retired requirement numbers from being recycled.
