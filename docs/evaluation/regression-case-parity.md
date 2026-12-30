# Receipt regression case parity

`receiptRegressionReport` compares a baseline and candidate only when their run IDs
are distinct and their completed case ID sets match. For every case, the recorded
expected finding count and clean classification must also match. Case order does not
affect parity. A pair that fails these evidence checks has the existing
`not_comparable` status, so a replay or a changed evaluation roster cannot pass on
precision alone.

The same validated baseline receipt may be reused by multiple comparisons. Each
candidate is checked independently against it, and an actual precision regression
still takes precedence in the overall report when other comparisons lack parity.
Precision arithmetic and policy defaults are unchanged.
