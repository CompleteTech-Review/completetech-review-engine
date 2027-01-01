# Paired precision and recall direction

`pairedDetectionDirection` in `packages/evaluation/src/paired-detection-direction.ts`
consumes the validated output of `presetPairedQualityShift`. For every paired
repository and PR identity, it independently classifies precision and recall as
improved, tied, declined, or undefined, and includes the identities in each bucket.
It carries through the builder's excluded PRs and unmapped totals.

Direction compares the integer ratios using cross multiplication, without rounding.
Precision is defined when `TP + FP` is positive; recall is defined when `TP + FN`
is positive. A metric is undefined for a PR if either side has a zero denominator.
The two metrics can move in opposite directions, and aggregate rates do not determine
these per PR directions. PR identity includes the repository, so equal PR numbers in
different repositories remain distinct.

This is an internal offline evaluation helper. It relies on
`presetPairedQualityShift` for selector validation, unique run membership, and
matching case and head coverage. It does not authenticate caller supplied mappings,
apply policy thresholds, or change production wiring or shared exports.
