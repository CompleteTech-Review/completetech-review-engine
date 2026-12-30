# Receipt regression case parity

`receiptRegressionReport` compares a baseline and candidate only when their run IDs
are distinct and their completed case ID sets match. For every case ID, both sides
must carry matching valid lowercase SHA-256 `caseDigest` and `headDigest` values,
along with the same recorded expected finding count and clean classification.
`resultDigest` may vary with model outputs, and case order does not affect parity.
A pair that fails these evidence checks or lacks valid digest pins has the existing
`not_comparable` status, so a replay, missing pin, or changed case snapshot cannot
pass on precision alone.

The same validated baseline receipt may be reused by multiple comparisons. Each
candidate is checked independently against it, and an actual precision regression
still takes precedence in the overall report when other comparisons lack parity.
Precision arithmetic and policy defaults are unchanged.
