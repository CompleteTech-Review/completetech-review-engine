# Baseline receipt capture

`baselineCostEvidenceReport` captures its evaluation, mapping, and observation
collections as plain data before deriving either precision or cost coverage. Receipt
validation and the cost pass therefore use the same evaluation rows. Accessor-backed
input properties, proxy arrays, sparse collections, and non-data rows are rejected;
rows are checked one at a time so larger collections do not need an intermediate
whole-input serialization. Exact receipt replay deduplication remains the behavior
provided by `groupedReceiptReport`.

The precision fields continue to match an ordinary grouped receipt report. Cost
coverage counts only distinct completed receipts and their completed cases. Failed
or incomplete receipts do not add expected cost cases, a genuine zero cost remains a
measured zero when coverage is complete, and missing mappings or observations keep
the cost summary unmeasured.

The capture provides a stable offline view of the caller supplied rows. It does not
authenticate those rows or connect to storage, a billing provider, or a network.
