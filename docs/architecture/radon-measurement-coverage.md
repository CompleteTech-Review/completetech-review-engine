# Radon measurement coverage

`projectRadonMeasurementCoverage` compares a bounded caller supplied inventory of
Python functions with normalized observations from Radon. Each expected entry has a
repository relative path, a qualified dotted identity and an expected source span.
Qualified identities include the containing names, so nested functions and methods
with the same short name in different classes remain distinct. Matching uses the
identity within the file; observed source references report the current span and
remain useful when lines shift.

Results distinguish an observed function above the threshold (`measured`), an
observed function at or below it (`below_threshold`), a missing observation in a
measured report (`absent_measurement`), an explicitly removed inventory entry
(`removed`), and a file parsing failure (`parsing_error`). A missing report is also
`absent_measurement`. Duplicate identities and duplicate observations are rejected
as ambiguous. The caller's normalized Radon version must equal the expected pinned
version. The projector limits inventory and observation counts and returns paths and
spans only; it never returns source code.

This internal helper does not parse Python, execute Radon, authenticate version
claims, or prove that the caller's inventory and reports are complete. The caller
must mark removed entries explicitly and provide the complete normalized report
observations for retained files. Package exports and complexity threshold policy are
unchanged.
