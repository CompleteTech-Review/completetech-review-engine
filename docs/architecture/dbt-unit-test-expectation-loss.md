# dbt unit test expectation loss

`compareDbtUnitTestExpectationLoss` compares bounded, caller decoded inventories by stable model and test IDs. Each fixture supplies the union of expected row field names, so a field explicitly set to `null` is present. The analyzer stores and accepts field names only; expected values are not part of the contract.

For retained models, `removedAssertions` identifies each prior test whose explicit expectation for a classified column is absent after the change. `lostCoverage` identifies a classified column only when the last comparable covering test is gone. A replacement test with another stable ID keeps coverage. Removed models are reported separately. SQL generated and incomplete fixtures, and incomplete inventories, are reported as unresolved and do not produce a proved last coverage loss. Source IDs identify the inventory that supplied each result.

The result is `model_inferred` evidence. Field presence does not prove value correctness, row completeness, test execution, passing status, or semantic equivalence. The caller is responsible for decoding and bounding inventories; this helper does not validate fixture semantics or run dbt.
