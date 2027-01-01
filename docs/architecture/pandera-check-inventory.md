# DataSteward Pandera check inventory

`assessDataStewardPanderaInventory` reconciles a caller supplied trusted roster
of expected Pandera checks against normalized validation summaries. A check
identity is the tuple of dataset ID, schema revision, dataframe or named column
scope, and check ID. Identical check IDs on different columns remain distinct.

The result lists missing expected identities and unique unexpected observed
identities. A delivered schema loading error is present in the inventory; it is
not mistaken for a missing delivery. Exact duplicate replays are accepted and
conflicting observations for one identity are rejected. Only expected checks
are delegated for evidence assessment, and complete coverage requires a complete
delivery with no missing or unexpected identities. Failure values and row data
are not accepted by the normalized adapter.

This is an offline projection of trusted normalized input. Callers must establish
that the roster is authoritative, the snapshot is from the intended execution,
the review scope is authorized and current, and each finding attribution is
valid. The output's evidence level can reach `test_reproduced` for a matching
attributed failure; it does not establish runtime verification or authenticate
CI provenance. The generic CI assessor remains unchanged.
