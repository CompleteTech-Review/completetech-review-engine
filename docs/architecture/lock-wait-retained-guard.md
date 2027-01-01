# RaceWatch retained-lock condition wait analysis

`findLockWaitRetainedGuards` is a bounded, advisory Tier 0 analysis over caller supplied observations. Lock and condition identities are normalized by the caller and compared as-is. The helper does not inspect or execute repository code.

A wait observation records the condition, associated mutex, whether that mutex is released before waiting, and (when known) the retained lock acquisition with its source location. The retained lock must differ from the associated mutex, and the caller supplied event order must place its acquisition before the wait. Missing ownership evidence makes the result inconclusive.

A notifier observation identifies one alternative notifying path with a stable caller supplied path identity. A witness requires the same condition, acquisition of the retained lock, and acquisition order before signalling on that very path. Observations from different paths are never combined. Complete notifier coverage is required before reporting a conclusion; incomplete coverage makes the result inconclusive. Distinct alternative paths are checked independently and a qualifying path can produce a witness even when another path cannot.

The event order values are local to each observed actor/path sequence and are supplied by the caller. Source locations are kept in the witness for review and are not used to infer execution order. The helper bounds combined wait and notifier observations at 2,000, identities at 256 characters, and repository relative paths at 1,024 characters. All results use `model_inferred` evidence. A witness indicates a possible retained-lock dependency around a condition wait; it does not establish that a deadlock is guaranteed or occurred.
