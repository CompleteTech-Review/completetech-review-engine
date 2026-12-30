# TestPilot check inventory integrity

The head evidence assembler applies the same bounded row contract as the existing head-check client to injected inventories. It accepts at most 1,000 rows, requires each row to have a positive safe run and app ID, a nonempty name of at most 255 characters, a recognized status, and a valid conclusion consistent with completion. Rows must be present and run IDs must be unique; identical duplicates are invalid too. A complete empty inventory remains available.

Malformed inventories produce `invalid_data` for checks while valid coverage remains available. A different installation, repository, or head retains `binding_mismatch`, including a run attached to another head. Check status and conclusion remain contextual and never add line coverage: only attributed coverage reports do that. Pending runs and completed failures remain valid rows.

Offline tests cover duplicate IDs, incomplete and sparse rows, inconsistent status and conclusion, the 1,000-row cap, empty inventories, independent coverage, successful checks without line attribution, and binding mismatches. No GitHub API request or live credential is used.
